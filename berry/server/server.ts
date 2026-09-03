import { createServer, request as httpRequest } from "node:http"
import type { IncomingMessage, OutgoingHttpHeaders, Server as HttpServer, ServerResponse } from "node:http"
import { request as httpsRequest } from "node:https"
import type { Socket } from "node:net"
import type { Duplex } from "node:stream"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import { Address } from "../memory/address.ts"
import type { Block, Content } from "../memory/block.ts"
import { callsOf, childHeadOf, contentOf } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import type { Json } from "../memory/codec.ts"
import { Quote } from "../memory/quote.ts"
import { Sequence } from "../memory/sequence.ts"
import { Tree } from "../memory/tree.ts"
import type { ModelEvents, ModelMessage, StreamEvent } from "../model/model.ts"
import { frameCallOf, frameOf } from "../processor/fork.ts"
import { costOf, type Spent } from "../processor/accounting.ts"
import { Resolver } from "../processor/resolver.ts"
import type { Logger } from "../infra/log.ts"
import type { World } from "../world/port.ts"
import type { PaneMessage, PaneSink } from "../world/pane.ts"
import type { PeerDoor } from "../world/peer.ts"
import type { BlobReceipt, BundleReceipt, FrameRow, LineagePage, LineageRow, Notification, PeerReceipt, ResourcePage, ResourceSpend, SightMessage, SightPage, TracePage, WireBlock, WireBody, WireContent, WireJson, WireMemoryEntry, WireOutputItem, WirePart, WireStreamEvent } from "./wire.ts"
import { BUNDLE_TYPE, EXECUTABLE_WALL, HEARTBEAT_MS, VIEW_EVENT_CAP, executableType, mediaEssence, WIRE_QUOTE_CHARS } from "./wire.ts"
import { injectPrelude } from "./view.ts"

/** THE MODEL SELECTION PORT: the catalog the operator may move the machine
 * onto, and the act itself — composition's, never the server's. */
export type ModelSelectionPort = Readonly<{ names: readonly string[]; select(name: string): void }>

/** THE NAMESPACE PORT: the operator's one binding act — a Tree under a
 * label in the seed — composition's, never the server's. */
export type NamespacePort = Readonly<{ install(label: string, tree: Address): void }>

/** THE RESOURCE PORT: the operator's declaration act on the resource table
 * (§12) — composition's; the server only carries the numbers. */
export type ResourcePort = Readonly<{ declare(update: Readonly<Record<string, unknown>>): void }>

export type ServerOptions = Readonly<{
  /** absent means the assembly is fixed: POST /model refuses */
  models?: ModelSelectionPort
  /** absent means the namespace is fixed: POST /install refuses */
  namespace?: NamespacePort
  /** absent means the resource table is fixed: POST /resources refuses */
  resources?: ResourcePort
  world: World
  events?: ModelEvents
  logger?: Logger
  origins?: readonly string[]
  uploadLimit?: number
  /** the peer door's admission (§12) — absent when the installation has no roster */
  peers?: PeerDoor
}>

type ByteRange = Readonly<{ start: number; end: number }>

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

/** Loopback transport. It projects Memory and delegates every write to World. */
export class BerryServer {
  readonly #world: World
  readonly #models: ModelSelectionPort | undefined
  readonly #namespace: NamespacePort | undefined
  readonly #resources: ResourcePort | undefined
  readonly #events: ModelEvents | undefined
  readonly #logger: Logger | undefined
  readonly #origins: readonly string[]
  readonly #peers: PeerDoor | undefined
  readonly #uploadLimit: number
  readonly #sockets = new Set<WebSocket>()
  readonly #http: HttpServer
  readonly #webSockets: WebSocketServer
  readonly #routeOrigins = new Map<string, RouteOrigin>()
  readonly #openingRouteOrigins = new Map<string, Promise<RouteOrigin>>()
  readonly #unsubscribeMemory: () => void
  readonly #unsubscribeActivity: () => void
  #listenHost: string | undefined
  #closing = false

  constructor(options: ServerOptions) {
    this.#world = options.world
    this.#models = options.models
    this.#namespace = options.namespace
    this.#resources = options.resources
    this.#events = options.events
    this.#logger = options.logger
    this.#origins = options.origins ?? []
    this.#peers = options.peers
    this.#uploadLimit = options.uploadLimit ?? 64 * 1024 * 1024
    if (!Number.isSafeInteger(this.#uploadLimit) || this.#uploadLimit <= 0) throw new Error("uploadLimit must be a positive integer")

    this.#http = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        this.#logger?.fault("request_failed", { hint: error instanceof Error ? error.message : String(error) })
        if (!response.headersSent) this.#fault(response, 400, "request_failed", error instanceof Error ? error.message : String(error))
        else response.end()
      })
    })
    this.#webSockets = new WebSocketServer({ noServer: true })
    this.#http.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://berry")
      if (url.pathname.startsWith("/route/")) {
        this.#routeUpgrade(request, socket, head, url)
        return
      }
      if (url.pathname === "/events" && this.#originAllowed(request.headers.origin)) {
        this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#connected(webSocket))
        return
      }
      // THE PANE RELAY, pure transport over the world's registry: the
      // host side is the glass shell behind the same origin gate as
      // /events; the drive side opens by its machine-minted token (the
      // capability handed only through the program's environment) and
      // states no origin — a foreign driving tool sends none. Bytes
      // cross verbatim; nothing here is parsed and nothing commits.
      const host = url.pathname.startsWith("/attach/host/")
        ? this.#world.paneByProcess(decodeURIComponent(url.pathname.slice("/attach/host/".length)))
        : undefined
      if (host !== undefined && this.#originAllowed(request.headers.origin)) {
        this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#paneWire(webSocket, (sink) => host.attachHost(sink), (message) => host.fromHost(message)))
        return
      }
      const drive = url.pathname.startsWith("/attach/") && !url.pathname.startsWith("/attach/host/")
        ? this.#world.paneByToken(url.pathname.slice("/attach/".length))
        : undefined
      if (drive !== undefined) {
        this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#paneWire(webSocket, (sink) => drive.attachDriver(sink), (message) => drive.fromDriver(message)))
        return
      }
      socket.destroy()
    })
    this.#unsubscribeMemory = this.#world.subscribe((head) => this.#broadcast({ kind: "memory", head: head.value }))
    this.#unsubscribeActivity = this.#world.subscribeActivity(() => {
      this.#retireRouteOrigins()
      this.#broadcast({ kind: "activity" })
    })
  }

  listen(port: number, host = "127.0.0.1"): Promise<void> {
    this.#listenHost = host
    return new Promise((resolve, reject) => {
      const failed = (error: Error): void => reject(error)
      this.#http.once("error", failed)
      this.#http.listen(port, host, () => {
        this.#http.off("error", failed)
        resolve()
      })
    })
  }

  address(): Readonly<{ host: string; port: number }> | undefined {
    const address = this.#http.address()
    return typeof address === "object" && address !== null ? { host: address.address, port: address.port } : undefined
  }

  async close(): Promise<void> {
    this.#closing = true
    await this.#world.shutdown()
    this.#unsubscribeMemory()
    this.#unsubscribeActivity()
    for (const socket of this.#sockets) socket.close()
    this.#webSockets.close()
    await Promise.allSettled(this.#openingRouteOrigins.values())
    await Promise.all([...this.#routeOrigins.values()].map((origin) => this.#closeRouteOrigin(origin)))
    this.#routeOrigins.clear()
    await new Promise<void>((resolve, reject) => this.#http.close((error) => error === undefined ? resolve() : reject(error)))
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://berry")
    if (url.pathname.startsWith("/route/")) {
      if (!this.#pageOriginAllowed(request.headers.origin)) {
        this.#fault(response, 403, "origin_forbidden", "a process route accepts its opaque live frame and configured origins")
        return
      }
      const routed = this.#routed(url)
      if (routed === undefined) {
        this.#deadDoor(url)
        this.#fault(response, 404, "route_gone", "the process is not live or has not published an HTTP route")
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
      return
    }
    // THE PAGE'S REACH: the opaque frame of a presented page reads its own
    // labels through the view door; every other door refuses it
    const viewRead = request.method === "GET" && url.pathname.startsWith("/view/")
    if (!(viewRead ? this.#pageOriginAllowed(request.headers.origin) : this.#originAllowed(request.headers.origin))) {
      this.#fault(response, 403, "origin_forbidden", viewRead ? "the view door accepts its opaque page frame, loopback origins and configured origins" : "this endpoint accepts loopback origins and configured origins")
      return
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, this.#headers({ "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" }))
      response.end()
      return
    }
    const route = `${request.method} ${url.pathname}`
    this.#logger?.trace(route)

    if (route === "GET /trace") {
      this.#answer(response, 200, this.#trace(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /compile") {
      this.#answer(response, 200, this.#sight(), { "cache-control": "no-store" })
      return
    }
    if (route === "POST /send") {
      await this.#send(request, response)
      return
    }
    if (route === "POST /model") {
      await this.#selectModel(request, response)
      return
    }
    if (route === "POST /install") {
      await this.#install(request, response)
      return
    }
    if (route === "POST /resources") {
      await this.#declareResources(request, response)
      return
    }
    if (route === "POST /interrupt") {
      const head = this.#world.registers.head.value
      this.#logger?.info("interrupt_received", { head, busy: this.#world.busy })
      const accepted = await this.#world.interrupt()
      this.#logger?.info("interrupt_answered", { head: this.#world.registers.head.value, busy: this.#world.busy, accepted })
      this.#answer(response, 200, this.#trace(), { "cache-control": "no-store" })
      return
    }
    if (route === "POST /blob") {
      await this.#upload(request, response)
      return
    }
    if (route === "GET /blob") {
      await this.#payload(request, response, url)
      return
    }
    if (route === "GET /memory") {
      this.#memory(response, url)
      return
    }
    if (route === "GET /lineage") {
      this.#lineage(response, url)
      return
    }
    if (route === "GET /bundle") {
      this.#bundle(response, url)
      return
    }
    if (route === "POST /bundle") {
      await this.#installBundle(request, response)
      return
    }
    if (route === "POST /peer") {
      await this.#peerWord(request, response)
      return
    }
    if (route === "GET /stream") {
      this.#stream(request, response)
      return
    }
    if (route === "GET /events") {
      this.#fault(response, 426, "upgrade_required")
      return
    }
    if (request.method === "GET" && url.pathname.startsWith("/view/")) {
      this.#view(response, url)
      return
    }
    this.#fault(response, 404, "route_unknown")
  }

  /** THE PROCESS ROUTE: one reverse transport whose endpoint is owned by a
   * live Computer session. The named `/route/<process>/` door resolves a
   * document to one isolated Berry-owned origin; that origin makes an
   * arbitrary site's `/` its own root rather than Berry's control root. The
   * private loopback target never crosses the wire. */
  #proxyRoute(request: IncomingMessage, response: ServerResponse, resolved: Pick<Routed, "process" | "prefix" | "target">, origin?: RouteOrigin): void {
    const headers = this.#upstreamHeaders(request, resolved.target, origin?.cookies)
    const send = resolved.target.protocol === "https:" ? httpsRequest : httpRequest
    const upstream = send(resolved.target, { method: request.method, headers }, (received) => {
      if (origin !== undefined) this.#rememberCookies(received.headers["set-cookie"], origin.cookies)
      const projected = this.#downstreamHeaders(received.headers, { publicRoot: resolved.prefix, target: resolved.target, privateCookies: origin !== undefined })
      response.writeHead(received.statusCode ?? 502, projected)
      received.pipe(response)
    })
    upstream.on("error", (error) => {
      this.#logger?.fault("process_route_unreachable", { process: resolved.process })
      if (!response.headersSent) this.#fault(response, 502, "route_unreachable", "the process route is unreachable")
      else response.destroy(error)
    })
    request.on("aborted", () => upstream.destroy())
    request.pipe(upstream)
  }

  async #enterRoute(response: ServerResponse, routed: Routed, request: IncomingMessage): Promise<void> {
    const origin = await this.#routeOrigin(routed.process)
    if (origin === undefined) {
      this.#fault(response, 404, "route_gone", "the process route disappeared before presentation")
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
    response.writeHead(307, this.#headers({
      location: location.toString(),
      "cache-control": "no-store",
      "access-control-allow-origin": "null",
    }))
    response.end()
  }

  async #routeOrigin(process: string): Promise<RouteOrigin | undefined> {
    if (this.#closing || this.#world.route(process) === undefined || this.#listenHost === undefined) return undefined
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
        if (!this.#opaqueOrigin(request.headers.origin)) {
          this.#fault(response, 403, "origin_forbidden", "a process origin accepts its opaque live frame")
          return
        }
        const route = this.#world.route(process)
        if (route === undefined || origin === undefined) {
          this.#fault(response, 404, "route_gone", "the process is not live")
          return
        }
        const askedEntry = url.searchParams.get(ROUTE_ENTRY)
        if (askedEntry !== null && askedEntry !== ROUTE_ENTRY_VALUE) {
          this.#fault(response, 404, "route_entry_unknown", "the process route entry does not stand")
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
        const route = this.#world.route(process)
        if (route === undefined || origin === undefined || !this.#opaqueOrigin(request.headers.origin)) {
          socket.destroy()
          return
        }
        this.#proxyUpgrade(request, socket, head, this.#originTarget(route.target, url), origin.cookies)
      })
      const failed = (error: Error): void => reject(error)
      server.once("error", failed)
      server.listen(0, this.#listenHost, () => {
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

  #retireRouteOrigins(): void {
    for (const [process, origin] of this.#routeOrigins) {
      if (this.#world.route(process) !== undefined) continue
      this.#routeOrigins.delete(process)
      void this.#closeRouteOrigin(origin)
    }
  }

  #closeRouteOrigin(origin: RouteOrigin): Promise<void> {
    for (const socket of origin.sockets) socket.destroy()
    if (!origin.server.listening) return Promise.resolve()
    return new Promise((resolve) => origin.server.close(() => resolve()))
  }

  #routeUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, url: URL): void {
    const resolved = this.#routed(url)
    if (resolved === undefined || !this.#pageOriginAllowed(request.headers.origin)) {
      socket.destroy()
      return
    }
    this.#proxyUpgrade(request, socket, head, resolved.target)
  }

  #proxyUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, target: URL, cookies?: ReadonlyMap<string, string>): void {
    const headers = this.#upstreamHeaders(request, target, cookies)
    headers["connection"] = "Upgrade"
    headers["upgrade"] = request.headers.upgrade ?? "websocket"
    const send = target.protocol === "https:" ? httpsRequest : httpRequest
    const upstream = send(target, { method: request.method, headers })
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

  /** THE DEAD DOOR: a request at /route/<process>/… for a process that
   * publishes no route is refused (route_gone) AND spoken once per process
   * into the record. A recorded page baked with that door polls it forever,
   * and its emptiness would otherwise be the operator's discovery alone;
   * the process name in the path is the record's own fact, so the machine
   * can say what it refused. Once per process: the echoes stop here. */
  readonly #deadDoors = new Set<string>()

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
    this.#world.notice([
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
    const route = this.#world.route(process)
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
    const headers: OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || name === "host" || name === "connection" || name === "upgrade" || name === "origin" || name === "referer") continue
      headers[name] = value
    }
    headers["host"] = target.host
    if (request.headers.host !== undefined && headers["x-forwarded-host"] === undefined) headers["x-forwarded-host"] = request.headers.host
    if (headers["x-forwarded-proto"] === undefined) headers["x-forwarded-proto"] = "http"
    if (cookies !== undefined && cookies.size > 0) {
      const carried = typeof headers["cookie"] === "string" ? headers["cookie"].split(";").map((part) => part.trim()).filter((part) => part !== "") : []
      const merged = new Map(carried.flatMap((part): readonly [string, string][] => {
        const split = part.indexOf("=")
        return split <= 0 ? [] : [[part.slice(0, split), part.slice(split + 1)]]
      }))
      // The route transport, not an opaque page, owns the upstream session.
      // A browser cookie with the same name cannot replace a cookie minted by
      // the private endpoint.
      for (const [name, value] of cookies) merged.set(name, value)
      headers["cookie"] = [...merged].map(([name, value]) => `${name}=${value}`).join("; ")
    }
    if (request.headers.origin !== undefined) headers["origin"] = target.origin
    if (request.headers.referer !== undefined) headers["referer"] = target.toString()
    return headers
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

  #downstreamHeaders(headers: IncomingMessage["headers"], route: Readonly<{ publicRoot: string; target: URL; privateCookies: boolean }>): OutgoingHttpHeaders {
    const projected: OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(headers)) {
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

  /** THE VIEW DOOR: the executable face of a standing graph value — a
   * `text/html` Payload runs as a page (the prelude injected, the wall
   * pinned), a Tree with an `index.html` is a site whose relative assets
   * resolve along its own labels. A projection of immutable bytes: the
   * door writes nothing, and a content address caches forever. History
   * still does not execute — reaching this door is the eye's deliberate
   * presentation, never the feed's reading. */
  #view(response: ServerResponse, url: URL): void {
    const [spelled = "", ...rawLabels] = url.pathname.slice("/view/".length).split("/")
    const labels = rawLabels.map((label) => decodeURIComponent(label)).filter((label) => label !== "")
    const address = Address.of(decodeURIComponent(spelled))
    if (address === undefined) {
      this.#fault(response, 404, "view_unknown", "the view door serves /view/<address>[/<path>]")
      return
    }
    const block = this.#world.read(address)
    if (block === undefined) {
      this.#fault(response, 404, "view_unknown")
      return
    }
    if (block.body.kind === "bytes") {
      if (labels.length > 0) {
        this.#fault(response, 404, "view_unknown", "a payload has no inner path")
        return
      }
      this.#face(response, address)
      return
    }
    if (Tree.of(block) !== undefined) {
      if (labels.length === 0) {
        response.writeHead(302, this.#headers({ location: `/view/${address.value}/index.html` }))
        response.end()
        return
      }
      let target: Address | undefined
      try {
        target = Tree.at(this.#world.memory, address, labels)
      } catch {
        target = undefined
      }
      const held = target === undefined ? undefined : this.#world.read(target)
      if (held?.body.kind === "bytes") {
        this.#face(response, held.address)
        return
      }
      if (Tree.of(held) !== undefined) {
        response.writeHead(302, this.#headers({ location: `${url.pathname}/index.html` }))
        response.end()
        return
      }
      this.#fault(response, 404, "view_unknown", "no such path in the tree")
      return
    }
    this.#fault(response, 404, "view_unknown", "the view door serves a Payload or a Tree site")
  }

  /** One face of one immutable Payload: html carries the prelude, every
   * executable type wears the one wall, and nothing is ever sniffed. */
  #face(response: ServerResponse, descriptor: Address): void {
    const payload = this.#world.payload(descriptor)
    const headers = {
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(executableType(payload.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
    }
    const bare = mediaEssence(payload.mediaType)
    if (bare === "text/html") {
      const bytes = new TextEncoder().encode(injectPrelude(payload.text()))
      response.writeHead(200, this.#headers({ ...headers, "content-type": payload.mediaType, "content-length": String(bytes.length) }))
      response.end(bytes)
      return
    }
    response.writeHead(200, this.#headers({ ...headers, "content-type": payload.mediaType, "content-length": String(payload.size) }))
    for (const chunk of payload.chunks()) response.write(chunk)
    response.end()
  }

  #trace(): TracePage {
    const registers = this.#world.registers
    const blocks = this.#world.lineage(this.#world.projection())
    const graph = new Graph(this.#world.memory)
    const trace = blocks.map((block) => this.#block(block))
    const descriptors = new Map<string, WireBlock>()
    for (const block of blocks) {
      const written = block.content.flatMap((part) => part.kind === "block" ? [part.block] : [])
      const designated = block.body.kind === "output" ? block.parents.slice(1) : []
      const references = [...written, ...designated]
      for (const reference of references) {
        if (descriptors.has(reference.value)) continue
        const referenced = this.#world.read(reference)
        if (referenced === undefined) continue
        if (referenced.body.kind === "bytes" || Tree.of(referenced) !== undefined) descriptors.set(reference.value, this.#block(referenced))
      }
    }
    const queue: string[] = []
    for (let at = blocks.length - 1; at >= 0 && blocks[at]?.body.kind !== "output"; at -= 1) {
      const block = blocks[at]
      if (block?.body.kind === "input") queue.unshift(block.address.value)
    }
    const returned = new Set<string>()
    for (const block of blocks) {
      const head = childHeadOf(block.body)
      if (head === undefined) continue
      const frame = frameOf(this.#world.memory, graph, head)
      if (frame !== undefined) returned.add(frame.value)
    }
    const tag = this.#world.read(registers.tag)
    const systemPart = tag?.content.find((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value))
    const system = systemPart?.kind === "json" && CanonicalCodec.isRecord(systemPart.value) && typeof systemPart.value["system"] === "string"
      ? systemPart.value["system"]
      : undefined
    // nothing suspends under the uniform form: a frame is `returned` once
    // its value stands, `current` otherwise — alive by the record,
    // wakeable by law; the top is always current
    const frames: FrameRow[] = [{ ...(system === undefined ? {} : { system }), state: "current" }]
    for (const block of blocks) {
      // only the processor's frame entry is a frame; a model's request —
      // any arity, one included — is the fork point, never a frame row
      const call = frameCallOf(this.#world.memory, graph, block)
      if (call === undefined) continue
      const state = returned.has(block.address.value) ? "returned" : "current"
      const system = CanonicalCodec.isRecord(call.args) ? Resolver.recorded(call.args["system"], block.parents) : undefined
      frames.push({ frame: block.address.value, ...(system === undefined ? {} : { system: system.value }), state })
    }
    let tools: readonly string[] = []
    const bindings: Record<string, string> = {}
    const names: Record<string, string> = {}
    try {
      const context = this.#world.context()
      tools = context.tools.map((tool) => tool.name)
      const labels = [...context.addresses]
        .filter(([designation]) => !designation.startsWith("#"))
        .sort(([left], [right]) => {
          const relative = Number(left.startsWith("./")) - Number(right.startsWith("./"))
          return relative !== 0 ? relative : left < right ? -1 : left > right ? 1 : 0
        })
      for (const [label, address] of labels) {
        bindings[label] = address.value
        names[address.value] ??= label
      }
    } catch {
      /* an invalid register file still has a trace; its view tables do not */
    }
    let resources: ResourcePage | undefined
    try {
      resources = this.#resourcePage()
    } catch {
      /* an invalid register file has no fold; the page still stands */
    }
    return {
      model: this.#world.modelName,
      ...(resources === undefined ? {} : { resources }),
      models: this.#models?.names ?? [],
      install: this.#namespace !== undefined,
      machineId: this.#world.identity,
      epoch: this.#world.epoch,
      status: "open",
      tip: registers.head.value,
      trace,
      queue,
      busy: this.#world.busy,
      state: {
        bindings,
        config: {
          head: registers.head.value,
          base: registers.base.value,
          tag: registers.tag.value,
          ...(registers.frame === undefined ? {} : { frame: registers.frame.value }),
          tools,
        },
      },
      frames,
      names,
      descriptors: [...descriptors.values()],
      views: this.#world.views(),
    }
  }

  /** THE RESOURCE PAGE: the declared table and the fold's numbers — the
   * contract's whole spend, the cost by the declared price row, and each
   * live frame's own spend — read from the record with the page. */
  #resourcePage(): ResourcePage {
    const spend = (spent: Spent): ResourceSpend => ({ steps: spent.steps, tokens: spent.tokens, acts: spent.acts, bytes: spent.bytes, contract: spent.contract.value })
    const declared = Object.fromEntries(Object.entries(this.#world.resources).filter((entry): entry is [string, number] => typeof entry[1] === "number"))
    const total = this.#world.spent()
    const price = this.#world.price
    const graph = new Graph(this.#world.memory)
    const top = this.#world.registers.head
    const frames = this.#world.projection()
      .filter((head) => !head.equals(top))
      .flatMap((head) => {
        const frame = frameOf(this.#world.memory, graph, head)
        return frame === undefined ? [] : [{ frame: frame.value, head: head.value, spent: spend(this.#world.spentAt(head)) }]
      })
    return {
      declared,
      spent: spend(total),
      ...(price === undefined ? {} : { cost: { usd: costOf(total.tokens, price), basis: "list" as const } }),
      frames,
      declare: this.#resources !== undefined,
    }
  }

  /** THE RESOURCE DOOR (POST /resources { tokens?, steps?, … }): the
   * operator moves the machine's walls and ceilings; the act lands as one
   * fresh declaration on the standing line — at once on an idle machine,
   * at the next cycle boundary of a running pass — and the page answers
   * with the new contract. A null unsets a wall; steps cannot be unset. */
  async #declareResources(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const resources = this.#resources
    if (resources === undefined) {
      this.#fault(response, 409, "resources_fixed", "this server's resource table is fixed by its assembly")
      return
    }
    const body = await this.#readJson(request)
    if (!CanonicalCodec.isRecord(body) || Object.keys(body).length === 0) {
      this.#fault(response, 400, "resources_invalid", "{ <resource>: <non-negative integer | null>, … } — steps, tokens, acts, deadlineS, slots, frames, depth, sessions")
      return
    }
    try {
      resources.declare(body)
    } catch (error) {
      this.#fault(response, 400, "resources_refused", error instanceof Error ? error.message : String(error))
      return
    }
    this.#logger?.info("resources_declared", { update: body, head: this.#world.registers.head.value })
    this.#answer(response, 200, this.#trace(), { "cache-control": "no-store" })
  }

  #sight(): SightPage {
    const context = this.#world.context()
    return {
      system: { address: context.system.address.value, content: [{ kind: "text", text: context.system.text }] },
      messages: context.messages.map((message) => this.#message(message)),
      tools: context.tools.map((tool) => tool.name),
    }
  }

  /** THE MODEL SELECTION DOOR (POST /model { name }): the operator moves
   * the machine onto a catalog entry and receives the page. A selection is
   * accepted at any moment: it lands at once on an idle machine and at the
   * next cycle boundary of a running pass; only an assembly the catalog
   * cannot build — an unknown name, a missing key — refuses. */
  async #selectModel(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const models = this.#models
    if (models === undefined) {
      this.#fault(response, 409, "model_fixed", "this server was assembled with one model and no catalog")
      return
    }
    const body = await this.#readJson(request)
    const name = CanonicalCodec.isRecord(body) ? body["name"] : undefined
    if (typeof name !== "string" || name === "") {
      this.#fault(response, 400, "model_invalid", "{ name: <a catalog model> }")
      return
    }
    if (!models.names.includes(name)) {
      this.#fault(response, 404, "model_unknown", `the catalog lists: ${models.names.join(", ")}`)
      return
    }
    try {
      models.select(name)
    } catch (error) {
      this.#fault(response, 409, "model_refused", error instanceof Error ? error.message : String(error))
      return
    }
    this.#logger?.info("model_selected", { model: name, head: this.#world.registers.head.value })
    this.#answer(response, 200, this.#trace(), { "cache-control": "no-store" })
  }

  /** THE INSTALLATION DOOR (POST /install { label, tree }): the operator
   * binds one admitted Tree under a label in the namespace; the running
   * machine reseeds and the page answers with the fresh declaration. */
  async #install(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const namespace = this.#namespace
    if (namespace === undefined) {
      this.#fault(response, 409, "namespace_fixed", "this server's namespace is one fixed bundle; no seed directory admits installation")
      return
    }
    const body = await this.#readJson(request)
    const label = CanonicalCodec.isRecord(body) ? body["label"] : undefined
    const spoken = CanonicalCodec.isRecord(body) ? body["tree"] : undefined
    if (typeof label !== "string" || label === "" || label === "." || label === ".." || /[/\\\0]/.test(label)) {
      this.#fault(response, 400, "label_invalid", "{ label: one directory segment, tree: <the Tree's address> }")
      return
    }
    const tree = typeof spoken === "string" ? Address.of(spoken) : undefined
    if (tree === undefined) {
      this.#fault(response, 400, "tree_invalid", "{ label: one directory segment, tree: <the Tree's address> }")
      return
    }
    if (Tree.of(this.#world.memory.get(tree)) === undefined) {
      this.#fault(response, 404, "tree_unknown", "the address does not name a standing Tree")
      return
    }
    try {
      namespace.install(label, tree)
    } catch (error) {
      this.#fault(response, 409, "install_refused", error instanceof Error ? error.message : String(error))
      return
    }
    this.#logger?.info("installed", { label, tree: tree.value, head: this.#world.registers.head.value })
    this.#answer(response, 200, this.#trace(), { "cache-control": "no-store" })
  }

  async #send(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await this.#readJson(request)
    if (!CanonicalCodec.isRecord(body)) {
      this.#fault(response, 400, "send_invalid")
      return
    }
    if (body["view"] !== undefined) {
      this.#act(response, body)
      return
    }
    const spoken = body["text"]
    const text = typeof spoken === "string" && spoken !== "" ? spoken : undefined
    const attached = body["attachments"]
    const attachments: Array<{ address: Address; name?: string }> = []
    if (attached !== undefined) {
      if (!Array.isArray(attached)) {
        this.#fault(response, 400, "send_invalid")
        return
      }
      try {
        for (const item of attached) {
          if (!CanonicalCodec.isRecord(item) || typeof item["block"] !== "string") throw new Error("attachment has no address")
          const address = Address.parse(item["block"])
          const block = this.#world.read(address)
          if (block?.body.kind !== "bytes" && Tree.of(block) === undefined) throw new Error("attachment does not name a Payload or Tree")
          const name = item["name"]
          if (name !== undefined && typeof name !== "string") throw new Error("attachment name is invalid")
          attachments.push({ address, ...(name === undefined || name === "" ? {} : { name }) })
        }
      } catch (error) {
        this.#fault(response, 400, "send_invalid", error instanceof Error ? error.message : undefined)
        return
      }
    }
    if (text === undefined && attachments.length === 0) {
      this.#fault(response, 400, "send_invalid", "send words, attachments, or both")
      return
    }
    const names = Object.fromEntries(attachments.filter((held) => held.name !== undefined).map((held) => [held.address.value, held.name as string]))
    const content: Content = [
      ...(Object.keys(names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: names } }]),
      ...(text === undefined ? [] : [{ kind: "text" as const, text }]),
      ...attachments.map((held) => ({ kind: "block" as const, block: held.address })),
    ]
    const address = this.#world.send(content)
    this.#answer(response, 202, { address: address.value })
  }

  /** THE VIEW ACT (POST /send): a human interaction on a presented control
   * returns as one ordinary input Block. `view` names the control — the
   * output that spoke its ```ui fence and the fence's zero-based physical
   * ordinal, so a client upgrade never renumbers the past — and exactly one
   * of `event` and `fault` carries the content. The whole request refuses
   * rather than half-lands; the act normalizes to [{json:{view:{slot,
   * event|fault}}}, {block: source}], so the source block part makes the
   * control's output a machine-authored typed parent the control cannot
   * forge. The machine gains no vocabulary here: the slot is the eye's
   * number, never parsed against the words. An event supersedes like any
   * operator word; a fault is a machine-side word staged at the cycle
   * boundary. */
  #act(response: ServerResponse, body: Readonly<{ [key: string]: WireJson }>): void {
    const expected = "{ view: { source: sha256:<hex>, slot: <int> }, event } | { view: { source, slot }, fault }"
    const view = body["view"]
    if (!CanonicalCodec.isRecord(view) || typeof view["source"] !== "string" || !Number.isSafeInteger(view["slot"]) || (view["slot"] as number) < 0) {
      this.#fault(response, 400, "view_act_invalid", expected)
      return
    }
    if (body["text"] !== undefined || body["attachments"] !== undefined) {
      this.#fault(response, 400, "view_act_invalid", "an act carries no words or attachments — send them as their own input")
      return
    }
    const event = body["event"]
    const pageFault = body["fault"]
    if ((event === undefined) === (pageFault === undefined)) {
      this.#fault(response, 400, "view_act_invalid", expected)
      return
    }
    const source = Address.of(view["source"])
    if (source === undefined) {
      this.#fault(response, 400, "view_act_invalid", expected)
      return
    }
    const block = this.#world.read(source)
    if (block?.body.kind !== "output") {
      this.#fault(response, 400, "view_act_invalid", "view.source must name a committed output block")
      return
    }
    const report = event !== undefined ? event : pageFault ?? null
    if (JSON.stringify(report).length > VIEW_EVENT_CAP) {
      this.#fault(response, 400, "view_act_invalid", `the report exceeds the door's cap of ${VIEW_EVENT_CAP} characters`)
      return
    }
    const slot = view["slot"] as number
    const content: Content = [
      { kind: "json", value: { view: { slot, ...(event !== undefined ? { event: report as Json } : { fault: report as Json }) } } },
      { kind: "block", block: source },
    ]
    if (event !== undefined) {
      const address = this.#world.send(content)
      this.#answer(response, 202, { address: address.value })
      return
    }
    this.#world.notice(content, "world", true)
    this.#answer(response, 202, {})
  }

  async #upload(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const mediaType = request.headers["content-type"]
    if (typeof mediaType !== "string" || mediaType === "") {
      this.#fault(response, 400, "blob_invalid")
      return
    }
    const pieces: Uint8Array[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = new Uint8Array(chunk as Buffer)
      size += bytes.length
      if (size > this.#uploadLimit) {
        this.#fault(response, 413, "blob_over_limit", `${this.#uploadLimit} bytes maximum`)
        return
      }
      pieces.push(bytes)
    }
    const payload = await this.#world.upload(pieces, mediaType)
    this.#answer(response, 201, { descriptor: payload.descriptor.value, mediaType: payload.mediaType, size: payload.size } satisfies BlobReceipt)
  }

  async #payload(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    let payload
    try {
      payload = this.#world.payload(Address.parse(url.searchParams.get("descriptor") ?? ""))
    } catch {
      this.#fault(response, 404, "blob_unknown")
      return
    }
    const asked = this.#range(request.headers.range, payload.size)
    if (asked === "unsatisfiable") {
      response.writeHead(416, this.#headers({ "content-range": `bytes */${payload.size}` }))
      response.end()
      return
    }
    const range = asked ?? { start: 0, end: payload.size }
    // Executable bytes execute on an opaque origin at every door that
    // serves them (EXECUTABLE_WALL); every payload answer refuses type
    // sniffing, so a declared media type is the only authority.
    response.writeHead(asked === undefined ? 200 : 206, this.#headers({
      "content-type": payload.mediaType,
      "content-length": String(range.end - range.start),
      "accept-ranges": "bytes",
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(executableType(payload.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
      ...(asked === undefined ? {} : { "content-range": `bytes ${range.start}-${range.end - 1}/${payload.size}` }),
    }))
    let offset = 0
    for (const chunk of payload.chunks()) {
      const from = Math.max(range.start - offset, 0)
      const to = Math.min(range.end - offset, chunk.length)
      if (from < to && !response.write(chunk.subarray(from, to))) await new Promise<void>((resolve) => response.once("drain", resolve))
      offset += chunk.length
      if (offset >= range.end) break
    }
    response.end()
  }

  #memory(response: ServerResponse, url: URL): void {
    const address = Address.of(url.searchParams.get("address") ?? "")
    if (address === undefined) {
      this.#fault(response, 400, "address_invalid")
      return
    }
    const entry = this.#world.inspect(address)
    if (entry === undefined) {
      this.#fault(response, 404, "address_unknown")
      return
    }
    const wire: WireMemoryEntry = entry.kind === "blob"
      ? { kind: "blob", address: entry.blob.address.value, size: entry.blob.size }
      : { kind: "block", block: this.#block(entry.block), size: entry.size }
    this.#answer(response, 200, wire)
  }

  /** THE SPINE DOOR: one page of the primary lineage, newest first —
   * the walk every register derivation folds, served as compact rows so
   * the memory screen can show the LINE without pulling the record
   * whole. A pure projection: summaries are derived, nothing commits. */
  #lineage(response: ServerResponse, url: URL): void {
    const spoken = url.searchParams.get("from")
    const from = spoken === null || spoken === "" ? this.#world.registers.head : Address.of(spoken)
    if (from === undefined) {
      this.#fault(response, 400, "address_invalid")
      return
    }
    const counted = Number(url.searchParams.get("count") ?? "120")
    const count = Number.isSafeInteger(counted) ? Math.min(Math.max(counted, 1), 500) : 120
    const rows: LineageRow[] = []
    let cursor: Address | undefined = from
    while (rows.length < count && cursor !== undefined) {
      const block = this.#world.read(cursor)
      if (block === undefined) {
        if (rows.length === 0) {
          this.#fault(response, 404, "address_unknown", "the lineage walks blocks — a blob has no line")
          return
        }
        cursor = undefined
        break
      }
      rows.push(this.#lineageRow(block))
      cursor = block.parents[0]
    }
    this.#answer(response, 200, { rows, ...(cursor === undefined ? {} : { next: cursor.value }) } satisfies LineagePage)
  }

  /** One block's compact face: first words, the called tool, a
   * receipt's verdict — enough to recognize the moment, never the
   * content itself. */
  #lineageRow(block: Block): LineageRow {
    const words = (content: Content): string =>
      content.filter((part) => part.kind === "text").map((part) => (part.kind === "text" ? part.text : "")).join(" ").replace(/\s+/g, " ").trim().slice(0, 140)
    const compact = (content: Content): string => {
      const part = content.find((held) => held.kind === "json")
      if (part?.kind !== "json") return ""
      try {
        return JSON.stringify(part.value).slice(0, 120)
      } catch {
        return ""
      }
    }
    const body = block.body
    const base = { address: block.address.value, provenance: block.provenance }
    if (body.kind === "bytes") {
      return { ...base, kind: "bytes", summary: `${body.mediaType} · ${body.size} bytes` }
    }
    if (body.kind === "input") {
      return { ...base, kind: "input", summary: words(body.content) || compact(body.content) || "input" }
    }
    if (body.kind === "output") {
      const call = callsOf(body.items)[0]
      const spokenCall = call === undefined ? "" : `${call.tool} ${JSON.stringify(call.args ?? null).slice(0, 90)}`
      return {
        ...base,
        kind: "output",
        summary: words(contentOf(body.items)) || spokenCall || body.status,
        status: body.status,
        ...(call === undefined ? {} : { tool: call.tool }),
      }
    }
    if (body.kind === "result") {
      return { ...base, kind: "result", summary: compact(body.content) || words(body.content) || "result" }
    }
    // a data block: a root declaration separates sections on the spine;
    // a Tree or Sequence names its shape; plain data speaks its words
    const value = block.content.find((part) => part.kind === "json")
    const configured = value?.kind === "json" && CanonicalCodec.isRecord(value.value) ? value.value : undefined
    if (configured !== undefined && typeof configured["system"] === "string" && typeof configured["namespace"] === "string" && typeof configured["tools"] === "string") {
      return { ...base, kind: "data", summary: `declaration · model ${String(configured["model"] ?? "?")}`, declaration: true }
    }
    const tree = Tree.of(block)
    if (tree !== undefined) return { ...base, kind: "data", summary: `tree · ${tree.entries.length} entries` }
    const sequence = Sequence.of(block)
    if (sequence !== undefined) return { ...base, kind: "data", summary: `sequence · ${sequence.values.length} values` }
    return { ...base, kind: "data", summary: words(block.content) || compact(block.content) || "data" }
  }

  #bundle(response: ServerResponse, url: URL): void {
    try {
      const root = Address.parse(url.searchParams.get("root") ?? "")
      const bytes = this.#world.export(root).encode()
      response.writeHead(200, this.#headers({ "content-type": BUNDLE_TYPE, "content-length": String(bytes.length) }))
      response.end(bytes)
    } catch {
      this.#fault(response, 404, "root_unknown")
    }
  }

  async #installBundle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const bytes = await this.#readBytes(request, this.#uploadLimit)
    const bundle = Bundle.decode(bytes)
    const roots = this.#world.import(bundle)
    this.#answer(response, 201, { committed: bundle.closure.entries.map((entry) => entry.address.value), roots: roots.map((root) => root.value) } satisfies BundleReceipt)
  }

  /** THE PEER DOOR (§12): transport over the world's admission — the door
   * object verifies, admits, imports and commits; this route only carries
   * bytes and states the verdict. */
  async #peerWord(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.#peers === undefined) {
      this.#fault(response, 404, "peer_disabled", "this installation has no roster — add peers.json beside the root and restart")
      return
    }
    const bytes = await this.#readBytes(request, this.#uploadLimit)
    const admission = this.#peers.admit(bytes)
    if ("refused" in admission) {
      const status = admission.refused === "peer_unknown" || admission.refused === "peer_signature_invalid" || admission.refused === "peer_sender_mismatch" ? 403 : 400
      this.#logger?.info("peer_refused", { code: admission.refused })
      this.#fault(response, status, admission.refused, admission.hint)
      return
    }
    this.#logger?.info("peer_admitted", { message: admission.message, ...(admission.already === true ? { already: true } : {}) })
    this.#answer(response, 201, { ok: true, message: admission.message, ...(admission.already === true ? { already: true } : {}) } satisfies PeerReceipt)
  }

  #stream(request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, this.#headers({ "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" }))
    response.write(": watching\n\n")
    const forward = (event: StreamEvent): void => {
      const frame: WireStreamEvent = { ...event, turn: this.#world.registers.head.value }
      response.write(`data: ${JSON.stringify(frame)}\n\n`)
    }
    const unsubscribe = this.#events?.subscribe(forward) ?? (() => undefined)
    const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), HEARTBEAT_MS)
    request.once("close", () => {
      clearInterval(heartbeat)
      unsubscribe()
    })
  }

  #connected(socket: WebSocket): void {
    this.#sockets.add(socket)
    const heartbeat = setInterval(() => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ kind: "heartbeat" } satisfies Notification))
    }, HEARTBEAT_MS)
    socket.once("close", () => {
      clearInterval(heartbeat)
      this.#sockets.delete(socket)
    })
  }

  /** One pane wire, either side: the WebSocket becomes a PaneSink and
   * every frame crosses the registry's relay verbatim — text and binary
   * preserved, closes stated with their law's code. */
  #paneWire(socket: WebSocket, attach: (sink: PaneSink) => (() => void) | undefined, receive: (message: PaneMessage) => void): void {
    const detach = attach({
      relay: (message) => {
        if (socket.readyState === socket.OPEN) socket.send(message.data, { binary: message.binary })
      },
      close: (code, reason) => {
        try {
          socket.close(code, reason)
        } catch {
          socket.terminate()
        }
      },
    })
    if (detach === undefined) return
    socket.on("message", (data, isBinary) => {
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
      receive({ binary: isBinary, data: new Uint8Array(bytes) })
    })
    socket.once("close", detach)
    socket.on("error", () => undefined)
  }

  #broadcast(notification: Notification): void {
    const encoded = JSON.stringify(notification)
    for (const socket of this.#sockets) if (socket.readyState === socket.OPEN) socket.send(encoded)
  }

  #block(block: Block): WireBlock {
    return {
      id: block.address.value,
      parents: block.parents.map((parent) => parent.value),
      body: this.#body(block),
      provenance: block.provenance,
    }
  }

  #body(block: Block): WireBody {
    const body = block.body
    switch (body.kind) {
      case "input": return { kind: "input", content: this.#content(body.content) }
      case "data": return { kind: "data", content: this.#content(body.content) }
      case "output": return {
        kind: "output",
        status: body.status,
        items: body.items.map((item): WireOutputItem => item.kind === "call"
          ? { kind: "call", tool: item.tool, args: item.args as WireJson }
          : this.#content([item])[0] as WirePart),
        ...(body.status === "incomplete" && body.reason !== undefined ? { reason: body.reason } : {}),
        ...(body.continuation === undefined ? {} : { continuation: body.continuation as WireJson }),
        ...(body.usage === undefined ? {} : { usage: body.usage }),
      }
      case "result": return { kind: "result", content: this.#content(body.content), ...(body.call === undefined ? {} : { call: body.call.value }), ...(body.at === undefined ? {} : { at: body.at }) }
      case "bytes": return { kind: "bytes", mediaType: body.mediaType, size: body.size, chunks: body.chunks.map((chunk) => ({ leaf: chunk.leaf.value, size: chunk.size })) }
    }
  }

  #content(content: Content): WireContent {
    return content.map((part): WirePart => {
      if (part.kind === "block") return { kind: "block", block: part.block.value }
      if (part.kind === "quote") {
        const text = Quote.of(this.#world.memory, part)
        return {
          kind: "quote",
          block: part.block.value,
          ...(part.offset === undefined ? {} : { offset: part.offset }),
          ...(part.end === undefined ? {} : { end: part.end }),
          text: text.slice(0, WIRE_QUOTE_CHARS),
          length: text.length,
        }
      }
      return part as WirePart
    })
  }

  #message(message: ModelMessage): SightMessage {
    return {
      address: message.address.value,
      role: message.role,
      content: message.content.map((block): WirePart => {
        if (block.type === "text") return { kind: "text", text: block.text }
        if (block.type === "tool_call") return { kind: "json", value: { tool_call: { id: block.callId, name: block.name, args: block.args as WireJson } } }
        if (block.type === "payload") return { kind: "json", value: { payload: { descriptor: block.descriptor.value, mediaType: block.mediaType, size: block.size } } }
        return { kind: "json", value: { tool_result: { id: block.callId, content: block.content, error: block.error === true } } }
      }),
    }
  }

  /** A process origin accepts only its opaque live frame (no Origin, or the sandbox's "null"). */
  #opaqueOrigin(origin: string | undefined): boolean {
    return origin === undefined || origin === "null"
  }

  /** A process route and the view door accept the opaque page frame (the
   * sandbox's "null") and the configured origins: the page's whole reach on
   * this origin, the prelude reporting every door outside it. */
  #pageOriginAllowed(origin: string | undefined): boolean {
    return origin === "null" || this.#originAllowed(origin)
  }

  #originAllowed(origin: string | undefined): boolean {
    if (origin === undefined || origin === "berry://app" || this.#origins.includes(origin)) return true
    try {
      const host = new URL(origin).hostname
      return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]"
    } catch {
      return false
    }
  }

  #range(header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined {
    const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "")
    if (match === null) return undefined
    const from = match[1] ?? ""
    const to = match[2] ?? ""
    let start = 0
    let end = size
    if (from === "" && to !== "") start = Math.max(0, size - Number(to))
    else {
      start = Number(from === "" ? 0 : from)
      end = to === "" ? size : Math.min(size, Number(to) + 1)
    }
    return !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start >= end ? "unsatisfiable" : { start, end }
  }

  async #readJson(request: IncomingMessage): Promise<WireJson> {
    const bytes = await this.#readBytes(request, 1_000_000)
    try {
      return JSON.parse(bytes.length === 0 ? "{}" : new TextDecoder().decode(bytes)) as WireJson
    } catch {
      throw new Error("request body is not JSON")
    }
  }

  async #readBytes(request: IncomingMessage, limit: number): Promise<Uint8Array> {
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = new Uint8Array(chunk as Buffer)
      size += bytes.length
      if (size > limit) throw new Error(`request exceeds ${limit} bytes`)
      chunks.push(bytes)
    }
    return Buffer.concat(chunks)
  }

  #headers(extra: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> {
    return { "access-control-allow-origin": "*", ...extra }
  }

  #answer(response: ServerResponse, status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): void {
    response.writeHead(status, this.#headers({ "content-type": "application/json", ...headers }))
    response.end(JSON.stringify(body))
  }

  #fault(response: ServerResponse, status: number, code: string, hint?: string): void {
    this.#answer(response, status, { fault: { code, ...(hint === undefined ? {} : { hint }) } })
  }
}
