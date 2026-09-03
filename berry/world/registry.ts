import { randomBytes } from "node:crypto"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { LogPort } from "../processor/port.ts"
import type { SessionPane, SessionRoute } from "./launch.ts"
import { jsonPointerSegments, loopbackEndpoint } from "./launch.ts"
import { PaneSession } from "./pane.ts"
import type { Delivery, RouteEvidence } from "./session.ts"
import { settledWithin, utf8Text } from "./session.ts"

/** THE LIVE ROUTE SEAM: a running program may publish one loopback HTTP
 * endpoint — by a single-key {"route": ...} stdout control, by the
 * recorded launch's JSON Pointer over structured stdout, or by the
 * recorded launch's declared `url`, which the machine probes until it
 * answers. A loopback http(s) `url` publishes; null withdraws; anything
 * else is refused OUT LOUD in the recorded event, because a silent
 * refusal is indistinguishable from agreement and teaches a false law.
 * The process registry alone holds a selected upstream: the record keeps
 * the declaration fact with the address replaced by a marker, so an
 * exported closure never carries a live capability; a declared endpoint
 * is the caller's own word and rides the launch. Berry's server reverse
 * proxies the endpoint at a path derived from process identity. Death
 * disconnects without GC: a session's end forgets its route, and lookup then
 * fails. Direct input on a presented route goes straight to the program and
 * BYPASSES the record by design.
 *
 * A live view has two faces, told apart by `kind`: a program-rasterized
 * `route` face (Berry proxies the program's loopback site) and a
 * client-rasterized `pane` face (a real browser guest the glass shell
 * renders; the machine only relays opaque driving bytes — see pane.ts). */
/** One standing route. A `declared` row came from the launch's own word
 * and is nobody's secret; every other row is a selected endpoint the
 * registry alone holds. `presentable` is the last probe's verdict on the
 * page: a 2xx or 3xx answer, the readiness canon — a titled route's tab
 * rises only on it. */
export type LiveRoute = Readonly<{ process: string; target: string; title?: string; raise?: boolean; declared?: true; presentable?: boolean }>
/** THE PRESENTABLE ANSWER: what a live tab may be raised on. */
export const presentable = (upstream: RouteEvidence): boolean => "status" in upstream && upstream.status >= 200 && upstream.status < 400
export type LiveView = Readonly<{ process: string; title: string; raise: boolean }> &
  (Readonly<{ kind: "route" }> | Readonly<{ kind: "pane" }>)
const ROUTE_ADDRESS_MARKER = "[live route address — held only by the process registry]"
const PANE_WIRE_MARKER = "[pane drive wire — held only by the process registry]"
/** A loopback http(s) address as a program prints it. */
const LOOPBACK_ADDRESS = /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):\d+/
/** THE UNPUBLISHED ADDRESS, stated where it appears: a loopback address on
 * an owned session's stdout opens nothing by itself — the operator's eye
 * lifts only a published route or a pane (a live model owned its server,
 * never declared the route, and handed the operator a localhost URL). */
const UNPUBLISHED_ADDRESS = '[a loopback address in this output is not a published route: no live view opens from it and the operator cannot reach it — spawn.route.url declares a fixed endpoint the machine probes until it answers, spawn.route.from selects a dynamic one from a complete JSON stdout line (route.title captions the live view), or the program prints {"route":{"url":"…","title":"…"}}]'

/** The one public spelling of a process route: the machine door path the glass and a page use. */
export const routeDoor = (process: string): string => `/route/${encodeURIComponent(process)}/`
/** The probe's evidence in words: what came back, and when the body fell
 * short of its own headers, exactly how short — an empty 2xx says so
 * because the tab it raises is blank. */
export const evidenceText = (upstream: RouteEvidence): string => {
  if ("error" in upstream) return `upstream did not answer: ${upstream.error} after ${upstream.ms} ms`
  const media = upstream.mediaType === undefined ? "" : ` ${upstream.mediaType}`
  const short = upstream.declared !== undefined && upstream.truncated === undefined && upstream.bytes < upstream.declared
  const body = short
    ? `${upstream.bytes} of ${upstream.declared} declared bytes`
    : `${upstream.bytes}${upstream.truncated === true ? "+" : ""} bytes`
  const blank = upstream.bytes === 0 && upstream.status >= 200 && upstream.status < 300 ? " — an empty body renders blank" : ""
  const named = upstream.title === undefined ? "" : `, titled “${upstream.title}”`
  return `upstream answered ${upstream.status}${media}, ${body}${named} in ${upstream.ms} ms${blank}`
}
/** How much of a probed body the machine reads before it stops counting. */
const PROBE_BODY_BOUND = 4 * 1024 * 1024
/** How much of an HTML answer's head the machine keeps to read its title. */
const TITLE_BOUND = 64 * 1024
/** THE DOCUMENT'S OWN NAME: an HTML answer's `<title>`, as the tab will
 * show it — a structural fact of the page, not a reading of its content
 * (a live tab once stood on "Index of /." while the receipt said 200 and
 * the model called the listing its page). Entities the title itself uses
 * read back; whitespace collapses; long titles are cut. */
const titleOf = (head: string): string | undefined => {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)
  if (match?.[1] === undefined) return undefined
  const text = match[1]
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim()
  if (text === "") return undefined
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}

type PaneLease = Readonly<{ session: PaneSession; title: string; raise: boolean }>

/** The loopback URL one RFC 6901 pointer selects from a structured line, or
 * nothing: the concealment of its spellings is the registry's one law
 * (`conceal`), not a second walk over this line. */
const selectedRoute = (value: Json, pointer: string): string | undefined => {
  let held: Json = value
  for (const segment of jsonPointerSegments(pointer)) {
    if (Array.isArray(held)) {
      if (!/^(0|[1-9]\d*)$/.test(segment)) return undefined
      const child = held[Number(segment)]
      if (child === undefined) return undefined
      held = child
      continue
    }
    if (!CanonicalCodec.isRecord(held) || !(segment in held)) return undefined
    const child = held[segment]
    if (child === undefined) return undefined
    held = child
  }
  return typeof held === "string" && held !== "" ? held : undefined
}

/** What the registry needs of the sessions it serves: a road to put its
 * evidence on, and whether the process it speaks of still stands. */
export type LiveRegistryDeps = Readonly<{
  /** The machine door's own loopback base (http://127.0.0.1:<port>) —
   * composition-stated; the pane drive wire absolutizes against it. */
  door: string | undefined
  /** Wall for one GET the machine makes against a route's upstream: the
   * upstream's answer is the liveness evidence in the record. */
  routeProbeMs: number
  deliver(process: string, delivery: Delivery): void
  alive(process: string): boolean
  closing(): boolean
  /** Diagnostics observe the route's transitions and never take part. */
  log?: LogPort
}>

/** THE LIVE REGISTRY: what only the registry holds — a route's loopback
 * endpoint, a pane's drive token — and the one law over it: it never
 * enters the record, and a view stands only from evidence (the upstream's
 * answer to the machine's probe, the program's drive attach), never from
 * a spawn's intent alone. Death forgets. */
export class LiveRegistry {
  readonly #deps: LiveRegistryDeps
  readonly #routes = new Map<string, LiveRoute>()
  readonly #panes = new Map<string, PaneLease>()
  readonly #paneTokens = new Map<string, PaneSession>()
  /** The readiness probes in flight, one per declared endpoint. */
  readonly #probing = new Map<string, AbortController>()

  constructor(deps: LiveRegistryDeps) {
    this.#deps = deps
  }

  /** Resolve one private upstream by its owning process. */
  route(process: string): LiveRoute | undefined {
    return this.#routes.get(process)
  }

  paneByToken(token: string): PaneSession | undefined {
    return this.#paneTokens.get(token)
  }

  paneByProcess(process: string): PaneSession | undefined {
    return this.#panes.get(process)?.session
  }

  /** The live views the glass shows: a titled route from its publication,
   * a pane from the moment its program attached the drive wire — never
   * from the spawn's intent alone (two launchers died at argv and the
   * glass had already raised two dead tabs). */
  views(): readonly LiveView[] {
    // a titled route is a view from the first presentable answer, never from
    // the program's word or the spawn's intent alone (a 404 once stood on
    // the operator's dock for half a minute as "the page")
    const routed = [...this.#routes.values()].flatMap((route): readonly LiveView[] => route.title === undefined || route.presentable !== true
      ? []
      : [{ kind: "route", process: route.process, title: route.title, raise: route.raise ?? true }])
    const panes = [...this.#panes.entries()].flatMap(([process, pane]): readonly LiveView[] => pane.session.driven
      ? [{ kind: "pane", process, title: pane.title, raise: pane.raise }]
      : [])
    return [...routed, ...panes]
  }

  /** THE CONCEALMENT, the registry's one law over every observation: what
   * only the registry holds — a live route's endpoint under each of its
   * spellings (the URL, its origin, host:port under every loopback name,
   * its long query values) and a pane's drive token — never enters the
   * record in a stream frame, a command's output, an admitted file or a
   * fetched page; each spelling reads as its marker. A bare port number is
   * not an endpoint and stays. Identity when nothing is held. */
  conceal(text: string): string {
    let shown = text
    for (const [spelling, marker] of this.#privateSpellings()) {
      if (shown.includes(spelling)) shown = shown.split(spelling).join(marker)
    }
    return shown
  }

  #privateSpellings(): readonly (readonly [string, string])[] {
    const spellings = new Map<string, string>()
    for (const route of this.#routes.values()) {
      if (route.declared === true) continue
      let target: URL
      try {
        target = new URL(route.target)
      } catch {
        spellings.set(route.target, ROUTE_ADDRESS_MARKER)
        continue
      }
      spellings.set(target.toString(), ROUTE_ADDRESS_MARKER)
      spellings.set(target.origin, ROUTE_ADDRESS_MARKER)
      spellings.set(target.host, ROUTE_ADDRESS_MARKER)
      if (target.port !== "") {
        for (const host of ["127.0.0.1", "localhost", "[::1]", "0.0.0.0"]) {
          spellings.set(`${target.protocol}//${host}:${target.port}`, ROUTE_ADDRESS_MARKER)
          spellings.set(`${host}:${target.port}`, ROUTE_ADDRESS_MARKER)
        }
      }
      for (const [name, value] of target.searchParams) {
        if (value === "") continue
        spellings.set(`${name}=${value}`, `${name}=${ROUTE_ADDRESS_MARKER}`)
        if (value.length >= 16) spellings.set(value, ROUTE_ADDRESS_MARKER)
      }
    }
    for (const token of this.#paneTokens.keys()) spellings.set(token, PANE_WIRE_MARKER)
    return [...spellings].filter(([spelling]) => spelling !== "").sort(([left], [right]) => right.length - left.length)
  }

  /** THE REGISTRY'S READING of one stream frame's text on its way into the
   * record: stdout is scanned for the route control language, a loopback
   * address without a publication is stated where it appears, and every
   * private spelling reads as its marker. */
  observe(process: string, route: SessionRoute | undefined, kind: "stdout" | "stderr", text: string): string {
    let shown = text
    if (kind === "stdout") shown = this.#scanRoutes(process, route, shown)
    // a declared endpoint is the launch's own word: its address in the
    // stream is neither unpublished nor private (a receipt once said
    // "published" and "not a published route" of one line)
    const declared = route !== undefined && "url" in route
    if (!declared && !this.#routes.has(process) && LOOPBACK_ADDRESS.test(shown)) shown = `${shown}${shown.endsWith("\n") ? "" : "\n"}${UNPUBLISHED_ADDRESS}\n`
    return this.conceal(shown)
  }

  /** Scan a suppressed stdout frame only for the live-route control language.
   * Returning undefined proves the bytes had no machine-visible effect. */
  controls(process: string, route: SessionRoute | undefined, bytes: Uint8Array): readonly string[] | undefined {
    const text = utf8Text(bytes)
    if (text === undefined) return undefined
    const controls = text.split("\n").flatMap((line) => {
      const scanned = this.#scanRoutes(process, route, line)
      return scanned === line ? [] : [scanned]
    })
    return controls.length === 0 ? undefined : controls
  }

  /** A route is either declared by the program with one exact control line or
   * selected from arbitrary structured launcher output by the launch's RFC
   * 6901 pointer. In both cases the upstream is replaced before admission. */
  #scanRoutes(process: string, route: SessionRoute | undefined, text: string): string {
    // a declared endpoint selects nothing from stdout; the control line still counts
    const policy = route !== undefined && "from" in route ? route : undefined
    if (policy === undefined && !text.includes('"route"')) return text
    return text.split("\n").map((line) => {
      const lead = line.trim()
      if (!(lead.startsWith("{") && lead.endsWith("}")) && !(lead.startsWith('"') && lead.endsWith('"'))) return line
      let value: Json
      try {
        value = JSON.parse(lead) as Json
      } catch {
        return line
      }
      if (CanonicalCodec.isRecord(value)) {
        const keys = Object.keys(value)
        if (keys.length === 1 && keys[0] === "route") return this.#admitRouteDeclaration(process, value["route"] as Json)
      }
      if (policy === undefined) return line
      const selected = selectedRoute(value, policy.from)
      if (selected === undefined) return line
      const admitted = this.#admitRoute(process, selected, policy.title, policy.raise)
      // admitted first, concealed second: the line's own spellings of the
      // endpoint it just declared are private the moment the registry holds it
      return admitted.ok ? `${this.conceal(line)}\n${admitted.message}` : admitted.message
    }).join("\n")
  }

  #admitRouteDeclaration(process: string, declared: Json): string {
    if (declared === null) {
      this.#endProbe(process)
      this.#routes.delete(process)
      this.#deps.log?.info("route_withdrawn", { process })
      return "[live route withdrawn]"
    }
    if (!CanonicalCodec.isRecord(declared)) {
      return '[route declaration refused: route_invalid — one JSON object {"route":{"url":"http://127.0.0.1:<port>","title":"...","raise":true}} or {"route":null}]'
    }
    const url = declared["url"]
    if (typeof url !== "string" || url === "") return "[route declaration refused: route_invalid — url must be a non-empty string]"
    const title = typeof declared["title"] === "string" && declared["title"] !== "" ? declared["title"].slice(0, 64) : undefined
    const admitted = this.#admitRoute(process, url, title, declared["raise"] !== false)
    return admitted.message
  }

  #admitRoute(process: string, target: string, title?: string, raise = true): Readonly<{ ok: boolean; message: string }> {
    const refuse = (code: string, expected: string): Readonly<{ ok: false; message: string }> => {
      this.#deps.log?.warn("route_refused", { process, code })
      return { ok: false, message: `[route declaration refused: ${code} — ${expected}]` }
    }
    const endpoint = loopbackEndpoint(target)
    if (endpoint === undefined) return refuse("route_origin_invalid", "url must be an absolute loopback http(s) URL with no userinfo — a process route is a local capability, never a remote address")
    if (title !== undefined && this.#panes.has(process)) return refuse("route_pane_standing", "this process already presents a pane; omit title when the route is API-only")
    // the program's own word supersedes a declared endpoint still being probed
    this.#endProbe(process)
    this.#routes.set(process, { process, target: endpoint, ...(title === undefined ? {} : { title, raise }) })
    this.#deps.log?.info("route_published", { process, door: routeDoor(process), origin: new URL(endpoint).origin, ...(title === undefined ? {} : { title }), binding: "selected" })
    this.#watch(process, endpoint, title, raise, false)
    return { ok: true, message: `[live route published${title === undefined ? "" : `: \"${title}\"`} at ${routeDoor(process)} — ${ROUTE_ADDRESS_MARKER}; the machine probes the upstream and its answer is the route event]` }
  }

  /** THE DECLARED ENDPOINT, bound early: the recorded launch names a fixed
   * loopback endpoint and the program owes no readiness line. Readiness is
   * the upstream's answer — the supervisor canon's readiness probe — so the
   * machine probes until the endpoint answers or the process ends, backing
   * off to one probe a second, and the route stands from the first answer,
   * never from the spawn's intent alone (a dead port must raise no tab).
   * The answer enters the record as the route event. Revival passes here
   * again with the same launch. */
  declare(process: string, route: SessionRoute & Readonly<{ url: string }>): void {
    const endpoint = loopbackEndpoint(route.url)
    if (endpoint === undefined) return
    this.#deps.log?.info("route_declared", { process, origin: new URL(endpoint).origin, ...(route.title === undefined ? {} : { title: route.title }) })
    this.#watch(process, endpoint, route.title, route.raise ?? true, true)
  }

  #endProbe(process: string): void {
    const probing = this.#probing.get(process)
    if (probing === undefined) return
    this.#probing.delete(process)
    probing.abort()
  }

  /** THE WATCH over one endpoint, the machine's own GET repeated with a
   * back-off to one probe a second, for as long as the process lives and
   * the route has not yet reached its standing: a declared row stands on
   * the first answer of any status (transport — the port listens), and a
   * titled route's VIEW stands on the first PRESENTABLE answer, 2xx or
   * 3xx, the readiness canon. Each of those two moments enters the record
   * as a route event; a selected row's refused first probe enters once
   * too, as it always did. The row keeps the last verdict, and `views`
   * derives the tab from it — evidence, never intent. */
  #watch(process: string, endpoint: string, title: string | undefined, raise: boolean, declared: boolean): void {
    this.#endProbe(process)
    if (!this.#deps.alive(process)) return
    const controller = new AbortController()
    this.#probing.set(process, controller)
    const standing = (): boolean => !controller.signal.aborted && !this.#deps.closing() && this.#deps.alive(process)
    const row = (): LiveRoute | undefined => this.#routes.get(process)
    const held = (): boolean => row()?.target === endpoint
    void (async () => {
      const started = Date.now()
      let interval = 100
      let attempt = 0
      let answered = false
      while (standing()) {
        attempt += 1
        const answer = await this.#get(endpoint, controller.signal)
        this.#deps.log?.trace("route_probe", { process, attempt, ...answer })
        if (!standing() || (!declared && !held())) break
        const upstream: RouteEvidence = declared ? { ...answer, ms: Date.now() - started } : answer
        const status = "status" in answer
        const shown = status && presentable(answer)
        const deliver = (): void => this.#deps.deliver(process, { kind: "route", ...(title === undefined ? {} : { title }), upstream })
        if (status && !held()) {
          // the first answer: the declared row stands (transport)
          this.#routes.set(process, { process, target: endpoint, ...(title === undefined ? {} : { title, raise }), declared: true, presentable: shown })
          this.#deps.log?.info("route_published", { process, door: routeDoor(process), origin: new URL(endpoint).origin, ...(title === undefined ? {} : { title }), binding: "declared", attempts: attempt, ms: Date.now() - started, presentable: shown })
          answered = true
          deliver()
        } else if (held()) {
          const before = row() as LiveRoute
          if (status) this.#routes.set(process, { ...before, presentable: shown })
          // the first answer of a selected row, refused or not, and the first
          // presentable answer after a non-presentable one, are the events
          if (!answered || (shown && before.presentable !== true)) {
            answered = true
            if (shown && before.presentable !== true) this.#deps.log?.info("route_presentable", { process, attempts: attempt, ms: Date.now() - started })
            deliver()
          }
        }
        // the standing reached: an untitled route on any answer, a titled one
        // on a presentable answer
        if (held() && answered && (title === undefined || row()?.presentable === true)) break
        // the back-off: one bounded wait that nothing settles, cut short by the abort
        await settledWithin(new Promise(() => undefined), interval, controller.signal)
        interval = Math.min(interval * 2, 1_000)
      }
      if (this.#probing.get(process) === controller) this.#probing.delete(process)
    })()
  }

  /** One GET against an upstream under the probe wall: what it answered —
   * the body read and counted up to its bound — or why it answered nothing. */
  #get(target: string, signal?: AbortSignal): Promise<RouteEvidence> {
    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.#deps.routeProbeMs)
    const abort = (): void => controller.abort()
    signal?.addEventListener("abort", abort, { once: true })
    const describe = (error: unknown): string => {
      const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined
      if (typeof cause?.code === "string") return cause.code
      if (error instanceof Error && error.name === "AbortError") return `no answer within ${this.#deps.routeProbeMs} ms`
      return error instanceof Error ? error.message : String(error)
    }
    return fetch(target, { method: "GET", redirect: "manual", signal: controller.signal })
      .then(async (response): Promise<RouteEvidence> => {
        const mediaType = response.headers.get("content-type")
        const length = response.headers.get("content-length")
        const declared = length !== null && /^\d+$/.test(length) ? Number(length) : undefined
        let bytes = 0
        let truncated = false
        const html = mediaType !== null && /^text\/html\b/i.test(mediaType)
        const head: Uint8Array[] = []
        let headBytes = 0
        if (response.body !== null) {
          try {
            for await (const chunk of response.body) {
              bytes += chunk.length
              if (html && headBytes < TITLE_BOUND) {
                head.push(chunk)
                headBytes += chunk.length
              }
              if (bytes >= PROBE_BODY_BOUND) {
                truncated = true
                await response.body.cancel().catch(() => undefined)
                break
              }
            }
          } catch {
            /* a body cut short is counted as far as it came */
          }
        }
        const title = html ? titleOf(new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(head).subarray(0, TITLE_BOUND))) : undefined
        return { status: response.status, ...(mediaType === null ? {} : { mediaType }), bytes, ...(declared === undefined ? {} : { declared }), ...(truncated ? { truncated: true as const } : {}), ...(title === undefined ? {} : { title }), ms: Date.now() - started }
      }, (error: unknown): RouteEvidence => ({ error: describe(error), ms: Date.now() - started }))
      .finally(() => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
      })
  }

  /** Provision the pane relay for one process: mint the drive token,
   * register the session, and answer the absolute drive wire. The token
   * lives in the register and the program's environment alone. */
  provision(process: string, pane: SessionPane): string {
    const door = this.#deps.door
    if (door === undefined) throw new Error("a pane view needs the machine door — this composition stated none")
    this.#endPane(process)
    let token = randomBytes(24).toString("hex")
    while (this.#paneTokens.has(token)) token = randomBytes(24).toString("hex")
    const title = pane.title.slice(0, 64)
    // THE PANE'S EVIDENCE, the probe's twin: the first drive attach is the
    // moment the view stands, and it enters the record as a pane event
    // that wakes nobody — the glass raises the tab on that fact.
    const session = new PaneSession(process, undefined, () => {
      if (!this.#deps.alive(process) || this.#deps.closing()) return
      this.#deps.deliver(process, { kind: "pane", title })
    })
    this.#panes.set(process, { session, title, raise: true })
    this.#paneTokens.set(token, session)
    return `${door.replace(/^http/, "ws")}/attach/${token}`
  }

  /** Death disconnects: the registry forgets the process's route, ends its
   * readiness probe, a dead address never shows again, and a pane's relay
   * severs both wires. */
  forget(process: string): void {
    this.#endProbe(process)
    if (this.#routes.delete(process)) this.#deps.log?.info("route_forgotten", { process })
    this.#endPane(process)
  }

  /** One lifecycle, both ends: provision set the relay AND the registry
   * row, so ending the pane forgets both — a spawn that failed after
   * provisioning must not leave a dead pane view standing. */
  #endPane(process: string): void {
    const lease = this.#panes.get(process)
    if (lease === undefined) return
    this.#panes.delete(process)
    for (const [token, held] of this.#paneTokens) {
      if (held === lease.session) this.#paneTokens.delete(token)
    }
    lease.session.end()
  }

  /** Every pane relay severed and every probe ended, ahead of the sessions' own stop. */
  shutdown(): void {
    for (const process of [...this.#probing.keys()]) this.#endProbe(process)
    for (const process of [...this.#panes.keys()]) this.#endPane(process)
  }
}
