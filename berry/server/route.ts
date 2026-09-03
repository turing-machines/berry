import { createServer, request as httpRequest } from "node:http"
import type { IncomingMessage, OutgoingHttpHeaders, Server as HttpServer, ServerResponse } from "node:http"
import { request as httpsRequest } from "node:https"
import type { Socket } from "node:net"
import type { Duplex } from "node:stream"
import type { Logger } from "../infra/log.ts"
import type { Content, Provenance } from "../memory/block.ts"
import type { LiveRoute } from "../world/registry.ts"
import { fault, headers } from "./answer.ts"

type RouteOrigin = {
  readonly process: string
  readonly server: HttpServer
  readonly sockets: Set<Socket>
  readonly cookies: Map<string, string>
  readonly port: number
}

type Routed = Readonly<{
  process: string
  prefix: string
  target: URL
  publicPath: string
  publicSearch: string
}>

const ROUTE_ENTRY = "__berry_route_entry"
const ROUTE_ENTRY_VALUE = "1"

/** A process origin accepts only its opaque live frame (no Origin, or the sandbox's "null"). */
const opaqueOrigin = (origin: string | undefined): boolean => origin === undefined || origin === "null"

/** What the route needs of the machine it fronts: the registry's upstream
 * for a process, the record for the one word it speaks, the listening
 * host its origins bind, and the server's own origin gate. */
export type ProcessRouteDeps = Readonly<{
  route(process: string): LiveRoute | undefined
  notice(content: Content, provenance: Provenance): void
  listenHost(): string | undefined
  closing(): boolean
  pageOriginAllowed(origin: string | undefined): boolean
  logger: Logger | undefined
}>

/** THE PROCESS ROUTE: one reverse transport whose endpoint is owned by a
 * live Computer session. The named `/route/<process>/` door resolves a
 * document to one isolated Berry-owned origin; that origin makes an
 * arbitrary site's `/` its own root rather than Berry's control root. The
 * private loopback target never crosses the wire: the transport owns the
 * upstream session's cookies, strips every spelling of an embedding
 * refusal, and rewrites redirects back onto the public door. An origin
 * lives while its process publishes and retires with it. */
export class ProcessRoute {
  readonly #deps: ProcessRouteDeps
  readonly #routeOrigins = new Map<string, RouteOrigin>()
  readonly #openingRouteOrigins = new Map<string, Promise<RouteOrigin>>()
  /** THE DEAD DOOR: a request at /route/<process>/… for a process that
   * publishes no route is refused (route_gone) AND spoken once per process
   * into the record. A recorded page baked with that door polls it forever,
   * and its emptiness would otherwise be the operator's discovery alone;
   * the process name in the path is the record's own fact, so the machine
   * can say what it refused. Once per process: the echoes stop here. */
  readonly #deadDoors = new Set<string>()

  constructor(deps: ProcessRouteDeps) {
    this.#deps = deps
  }

  /** The named door, /route/<process>/…, for one request. */
  async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    if (!this.#deps.pageOriginAllowed(request.headers.origin)) {
      fault(response, 403, "origin_forbidden", "a process route accepts its opaque live frame and configured origins")
      return
    }
    const routed = this.#routed(url)
    if (routed === undefined) {
      this.#deps.logger?.info("route_gone", { path: url.pathname })
      this.#deadDoor(url)
      fault(response, 404, "route_gone", "the process is not live or has not published an HTTP route")
      return
    }
    // A document needs a real origin root: a path-prefix proxy cannot
    // preserve `location = "/"`, root-relative assets, cookie paths, or a
    // service worker for an arbitrary application. Programmatic requests
    // from an opaque recorded page stay on the named route; navigation is
    // resolved once to the route's isolated Berry-owned origin.
    if (this.#documentNavigation(request)) {
      await this.#enterRoute(response, routed, request)
    } else {
      this.#proxyRoute(request, response, routed)
    }
  }

  /** The named door's WebSocket upgrade, proxied to the upstream verbatim. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, url: URL): void {
    const resolved = this.#routed(url)
    if (resolved === undefined || !this.#deps.pageOriginAllowed(request.headers.origin)) {
      socket.destroy()
      return
    }
    this.#proxyUpgrade(request, socket, head, resolved.target)
  }

  /** An origin outlives no route: every origin whose process no longer publishes closes. */
  retire(): void {
    for (const [process, origin] of this.#routeOrigins) {
      if (this.#deps.route(process) !== undefined) continue
      this.#routeOrigins.delete(process)
      void this.#closeRouteOrigin(origin)
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.#openingRouteOrigins.values())
    await Promise.all([...this.#routeOrigins.values()].map((origin) => this.#closeRouteOrigin(origin)))
    this.#routeOrigins.clear()
  }

  #proxyRoute(request: IncomingMessage, response: ServerResponse, resolved: Pick<Routed, "process" | "prefix" | "target">, origin?: RouteOrigin): void {
    const upstreamHeaders = this.#upstreamHeaders(request, resolved.target, origin?.cookies)
    const send = resolved.target.protocol === "https:" ? httpsRequest : httpRequest
    const started = Date.now()
    const upstream = send(resolved.target, { method: request.method, headers: upstreamHeaders }, (received) => {
      if (origin !== undefined) this.#rememberCookies(received.headers["set-cookie"], origin.cookies)
      const projected = this.#downstreamHeaders(received.headers, { publicRoot: resolved.prefix, target: resolved.target, privateCookies: origin !== undefined })
      response.writeHead(received.statusCode ?? 502, projected)
      // THE DOOR'S OWN ACCOUNT of what the glass was served: a diagnostic
      // line, never a record (an access log is not computational history)
      let bytes = 0
      received.on("data", (chunk: Buffer) => { bytes += chunk.length })
      received.on("end", () => this.#deps.logger?.trace("route_request", { process: resolved.process, method: request.method, path: `${resolved.target.pathname}${resolved.target.search}`, status: received.statusCode, mediaType: received.headers["content-type"], bytes, ms: Date.now() - started }))
      received.pipe(response)
    })
    upstream.on("error", (error) => {
      this.#deps.logger?.fault("process_route_unreachable", { process: resolved.process })
      if (!response.headersSent) fault(response, 502, "route_unreachable", "the process route is unreachable")
      else response.destroy(error)
    })
    request.on("aborted", () => upstream.destroy())
    request.pipe(upstream)
  }

  async #enterRoute(response: ServerResponse, routed: Routed, request: IncomingMessage): Promise<void> {
    const origin = await this.#routeOrigin(routed.process)
    if (origin === undefined) {
      fault(response, 404, "route_gone", "the process route disappeared before presentation")
      return
    }
    // The published query is an entry capability, not a query to append to
    // every later asset. The route origin's reserved marker distinguishes an
    // entry request from the application's later root navigation without a
    // pending table or per-opening state.
    const location = new URL(`http://${request.headers.host ?? "127.0.0.1"}`)
    location.port = String(origin.port)
    location.pathname = routed.publicPath
    location.search = routed.publicSearch
    location.searchParams.set(ROUTE_ENTRY, ROUTE_ENTRY_VALUE)
    response.writeHead(307, headers({
      location: location.toString(),
      "cache-control": "no-store",
      "access-control-allow-origin": "null",
    }))
    response.end()
  }

  async #routeOrigin(process: string): Promise<RouteOrigin | undefined> {
    const listenHost = this.#deps.listenHost()
    if (this.#deps.closing() || this.#deps.route(process) === undefined || listenHost === undefined) return undefined
    const standing = this.#routeOrigins.get(process)
    if (standing !== undefined) return standing
    const opening = this.#openingRouteOrigins.get(process)
    if (opening !== undefined) return opening
    const created = new Promise<RouteOrigin>((resolve, reject) => {
      const sockets = new Set<Socket>()
      const cookies = new Map<string, string>()
      let origin: RouteOrigin | undefined
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://route")
        if (!opaqueOrigin(request.headers.origin)) {
          fault(response, 403, "origin_forbidden", "a process origin accepts its opaque live frame")
          return
        }
        const route = this.#deps.route(process)
        if (route === undefined || origin === undefined) {
          fault(response, 404, "route_gone", "the process is not live")
          return
        }
        const askedEntry = url.searchParams.get(ROUTE_ENTRY)
        if (askedEntry !== null && askedEntry !== ROUTE_ENTRY_VALUE) {
          fault(response, 404, "route_entry_unknown", "the process route entry does not stand")
          return
        }
        const target = askedEntry === null ? this.#originTarget(route.target, url) : this.#entryTarget(route.target, url)
        this.#proxyRoute(request, response, { process, prefix: "/", target }, origin)
      })
      server.on("connection", (socket) => {
        sockets.add(socket)
        socket.once("close", () => sockets.delete(socket))
      })
      server.on("upgrade", (request, socket, head) => {
        const url = new URL(request.url ?? "/", "http://route")
        const route = this.#deps.route(process)
        if (route === undefined || origin === undefined || !opaqueOrigin(request.headers.origin)) {
          socket.destroy()
          return
        }
        this.#proxyUpgrade(request, socket, head, this.#originTarget(route.target, url), origin.cookies)
      })
      const failed = (error: Error): void => reject(error)
      server.once("error", failed)
      server.listen(0, listenHost, () => {
        server.off("error", failed)
        const address = server.address()
        if (typeof address !== "object" || address === null) {
          reject(new Error("route origin did not acquire an address"))
          return
        }
        origin = { process, server, sockets, cookies, port: address.port }
        this.#routeOrigins.set(process, origin)
        resolve(origin)
      })
    }).finally(() => this.#openingRouteOrigins.delete(process))
    this.#openingRouteOrigins.set(process, created)
    return created
  }

  #originTarget(published: string, request: URL): URL {
    const target = new URL(published)
    target.pathname = request.pathname
    const search = new URLSearchParams(request.search)
    search.delete(ROUTE_ENTRY)
    target.search = search.toString()
    target.hash = ""
    return target
  }

  #documentNavigation(request: IncomingMessage): boolean {
    if (request.method !== "GET") return false
    const destination = request.headers["sec-fetch-dest"]
    if (destination === "document" || destination === "iframe") return true
    return request.headers["sec-fetch-mode"] === "navigate"
  }

  #entryTarget(published: string, request: URL): URL {
    const target = new URL(published)
    target.pathname = request.pathname
    for (const [name, value] of request.searchParams) if (name !== ROUTE_ENTRY) target.searchParams.set(name, value)
    target.hash = ""
    return target
  }

  #closeRouteOrigin(origin: RouteOrigin): Promise<void> {
    for (const socket of origin.sockets) socket.destroy()
    if (!origin.server.listening) return Promise.resolve()
    return new Promise((resolve) => origin.server.close(() => resolve()))
  }

  #proxyUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, target: URL, cookies?: ReadonlyMap<string, string>): void {
    const upstreamHeaders = this.#upstreamHeaders(request, target, cookies)
    upstreamHeaders["connection"] = "Upgrade"
    upstreamHeaders["upgrade"] = request.headers.upgrade ?? "websocket"
    const send = target.protocol === "https:" ? httpsRequest : httpRequest
    const upstream = send(target, { method: request.method, headers: upstreamHeaders })
    upstream.once("upgrade", (received, peer, peerHead) => {
      const status = `HTTP/${received.httpVersion} ${received.statusCode ?? 101} ${received.statusMessage ?? "Switching Protocols"}\r\n`
      const fields = received.rawHeaders.reduce((text, value, at) => text + (at % 2 === 0 ? `${value}: ` : `${value}\r\n`), "")
      socket.write(`${status}${fields}\r\n`)
      if (peerHead.length > 0) socket.write(peerHead)
      if (head.length > 0) peer.write(head)
      peer.pipe(socket)
      socket.pipe(peer)
    })
    upstream.once("response", () => socket.destroy())
    upstream.once("error", () => socket.destroy())
    upstream.end()
  }

  #deadDoor(url: URL): void {
    const spelled = url.pathname.slice("/route/".length).split("/")[0] ?? ""
    let process: string
    try {
      process = decodeURIComponent(spelled)
    } catch {
      return
    }
    if (!process.startsWith("process:") || this.#deadDoors.has(process)) return
    this.#deadDoors.add(process)
    const door = `/route/${encodeURIComponent(process)}/`
    this.#deps.notice([
      { kind: "json", value: { event: "route_gone", process, door, path: url.pathname } },
      { kind: "text", text: `[the route door ${door} was asked for ${url.pathname}, but that process publishes no route: it is not live, or it never printed the readiness line spawn.route.from selects — a page baked with this door shows nothing until a live process publishes under it; a page the routed process serves itself needs no baked door]\n` },
    ], "process")
  }

  #routed(url: URL): Routed | undefined {
    const path = url.pathname.slice("/route/".length)
    const slash = path.indexOf("/")
    const spelled = slash < 0 ? path : path.slice(0, slash)
    if (spelled === "") return undefined
    let process: string
    try {
      process = decodeURIComponent(spelled)
    } catch {
      return undefined
    }
    const route = this.#deps.route(process)
    if (route === undefined) return undefined
    const prefix = `/route/${encodeURIComponent(process)}/`
    const suffix = slash < 0 ? "" : path.slice(slash + 1)
    const target = new URL(route.target)
    const rootPath = target.pathname.endsWith("/") ? target.pathname : `${target.pathname}/`
    if (suffix !== "") target.pathname = `${rootPath}${suffix}`.replaceAll(/\/{2,}/g, "/")
    if (url.search !== "") {
      for (const [name, value] of url.searchParams) target.searchParams.set(name, value)
    }
    return { process, prefix, target, publicPath: target.pathname, publicSearch: url.search }
  }

  #upstreamHeaders(request: IncomingMessage, target: URL, cookies?: ReadonlyMap<string, string>): OutgoingHttpHeaders {
    const projected: OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || name === "host" || name === "connection" || name === "upgrade" || name === "origin" || name === "referer") continue
      projected[name] = value
    }
    projected["host"] = target.host
    if (request.headers.host !== undefined && projected["x-forwarded-host"] === undefined) projected["x-forwarded-host"] = request.headers.host
    if (projected["x-forwarded-proto"] === undefined) projected["x-forwarded-proto"] = "http"
    if (cookies !== undefined && cookies.size > 0) {
      const carried = typeof projected["cookie"] === "string" ? projected["cookie"].split(";").map((part) => part.trim()).filter((part) => part !== "") : []
      const merged = new Map(carried.flatMap((part): readonly [string, string][] => {
        const split = part.indexOf("=")
        return split <= 0 ? [] : [[part.slice(0, split), part.slice(split + 1)]]
      }))
      // The route transport, not an opaque page, owns the upstream session.
      // A browser cookie with the same name cannot replace a cookie minted by
      // the private endpoint.
      for (const [name, value] of cookies) merged.set(name, value)
      projected["cookie"] = [...merged].map(([name, value]) => `${name}=${value}`).join("; ")
    }
    if (request.headers.origin !== undefined) projected["origin"] = target.origin
    if (request.headers.referer !== undefined) projected["referer"] = target.toString()
    return projected
  }

  #rememberCookies(values: string | readonly string[] | undefined, cookies: Map<string, string>): void {
    const spelled: readonly string[] = values === undefined ? [] : typeof values === "string" ? [values] : values
    for (const cookie of spelled) {
      const [pair = "", ...attributes] = cookie.split(";")
      const split = pair.indexOf("=")
      if (split <= 0) continue
      const name = pair.slice(0, split).trim()
      const value = pair.slice(split + 1).trim()
      const expired = value === "" || attributes.some((attribute) => /^\s*max-age\s*=\s*0\s*$/i.test(attribute))
      if (expired) cookies.delete(name)
      else cookies.set(name, value)
    }
  }

  #downstreamHeaders(received: IncomingMessage["headers"], route: Readonly<{ publicRoot: string; target: URL; privateCookies: boolean }>): OutgoingHttpHeaders {
    const projected: OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(received)) {
      // A process route is the operator's explicit consent to frame this
      // process-owned site.  XFO, CSP frame-ancestors and CORP are three
      // spellings of an upstream embedding refusal; forwarding only one of
      // them made a successfully proxied document render as an empty frame.
      // The opaque iframe and route-origin gate remain the authority wall.
      if (value === undefined || name === "connection" || name === "transfer-encoding" || name === "x-frame-options" || name === "cross-origin-resource-policy") continue
      if (name === "content-security-policy") {
        const values = Array.isArray(value) ? value : [value]
        const retained = values.map((policy) => policy.split(";").map((directive) => directive.trim()).filter((directive) => directive !== "" && !directive.toLowerCase().startsWith("frame-ancestors")).join("; ")).filter((policy) => policy !== "")
        if (retained.length > 0) projected[name] = retained.join(", ")
        continue
      }
      if (name === "location" && typeof value === "string") {
        let moved: URL
        try {
          moved = new URL(value, route.target)
        } catch {
          continue
        }
        if (moved.origin !== route.target.origin) {
          projected[name] = value
          continue
        }
        for (const [secretName, secretValue] of route.target.searchParams) {
          if (moved.searchParams.get(secretName) === secretValue) moved.searchParams.delete(secretName)
        }
        projected[name] = `${route.publicRoot}${moved.pathname.replace(/^\//, "")}${moved.search}${moved.hash}`
        continue
      }
      if (name === "set-cookie") {
        if (route.privateCookies) continue
        const values = Array.isArray(value) ? value : [value]
        projected[name] = values.map((cookie) => {
          const withoutDomain = cookie.replace(/;\s*Domain=[^;]*/ig, "")
          return route.publicRoot === "/"
            ? withoutDomain
            : /;\s*Path=/i.test(withoutDomain)
              ? withoutDomain.replace(/;\s*Path=[^;]*/i, `; Path=${route.publicRoot}`)
              : `${withoutDomain}; Path=${route.publicRoot}`
        })
        continue
      }
      projected[name] = value
    }
    projected["access-control-allow-origin"] = "null"
    projected["access-control-allow-credentials"] = "true"
    projected["referrer-policy"] = "no-referrer"
    return projected
  }
}
