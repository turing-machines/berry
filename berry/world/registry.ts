import { randomBytes } from "node:crypto"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { SessionPane, SessionRoute } from "./launch.ts"
import { jsonPointerSegments } from "./launch.ts"
import { PaneSession } from "./pane.ts"
import type { Delivery, RouteEvidence } from "./session.ts"
import { utf8Text } from "./session.ts"

/** THE LIVE ROUTE SEAM: a running program may publish one loopback HTTP
 * endpoint — either by a single-key {"route": ...} stdout control or by
 * the recorded launch's JSON Pointer over structured stdout. A loopback
 * http(s) `url` publishes; null withdraws; anything else is refused OUT
 * LOUD in the recorded event, because a silent refusal is
 * indistinguishable from agreement and teaches a false law. The
 * process registry alone holds the upstream: the record keeps the
 * declaration fact with the address replaced by a marker, so an
 * exported closure never carries a live capability. Berry's server reverse
 * proxies the endpoint at a path derived from process identity. Death
 * disconnects without GC: a session's end forgets its route, and lookup then
 * fails. Direct input on a presented route goes straight to the program and
 * BYPASSES the record by design.
 *
 * A live view has two faces, told apart by `kind`: a program-rasterized
 * `route` face (Berry proxies the program's loopback site) and a
 * client-rasterized `pane` face (a real browser guest the glass shell
 * renders; the machine only relays opaque driving bytes — see pane.ts). */
export type LiveRoute = Readonly<{ process: string; target: string; title?: string; raise?: boolean }>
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
const UNPUBLISHED_ADDRESS = '[a loopback address in this output is not a published route: no live view opens from it and the operator cannot reach it — spawn.route.from selects it from one complete JSON stdout line (with route.title for a live view), or the program prints {"route":{"url":"…","title":"…"}}]'

/** The one public spelling of a process route: the machine door path the glass and a page use. */
export const routeDoor = (process: string): string => `/route/${encodeURIComponent(process)}/`
export const evidenceText = (upstream: RouteEvidence): string => "error" in upstream
  ? `upstream did not answer: ${upstream.error} after ${upstream.ms} ms`
  : `upstream answered ${upstream.status}${upstream.mediaType === undefined ? "" : ` ${upstream.mediaType}`} in ${upstream.ms} ms`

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
  /** Wall for the one GET the machine makes against a freshly published
   * route: the upstream's answer is the liveness evidence in the record. */
  routeProbeMs: number
  deliver(process: string, delivery: Delivery): void
  alive(process: string): boolean
  closing(): boolean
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
    const routed = [...this.#routes.values()].flatMap((route): readonly LiveView[] => route.title === undefined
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
    if (!this.#routes.has(process) && LOOPBACK_ADDRESS.test(shown)) shown = `${shown}${shown.endsWith("\n") ? "" : "\n"}${UNPUBLISHED_ADDRESS}\n`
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
  #scanRoutes(process: string, policy: SessionRoute | undefined, text: string): string {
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
      this.#routes.delete(process)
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
    const refuse = (code: string, expected: string): Readonly<{ ok: false; message: string }> => ({ ok: false, message: `[route declaration refused: ${code} — ${expected}]` })
    let parsed: URL
    try {
      parsed = new URL(target)
    } catch {
      return refuse("route_origin_invalid", "url must be a valid absolute URL")
    }
    const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]" || parsed.hostname === "::1"
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !loopback || parsed.username !== "" || parsed.password !== "") {
      return refuse("route_origin_invalid", "loopback http(s) with no userinfo — a process route is a local capability, never a remote address")
    }
    if (title !== undefined && this.#panes.has(process)) return refuse("route_pane_standing", "this process already presents a pane; omit title when the route is API-only")
    const endpoint = parsed.toString()
    this.#routes.set(process, { process, target: endpoint, ...(title === undefined ? {} : { title, raise }) })
    this.#probe(process, endpoint, title)
    return { ok: true, message: `[live route published${title === undefined ? "" : `: \"${title}\"`} at ${routeDoor(process)} — ${ROUTE_ADDRESS_MARKER}; the glass raises its live tab once the upstream answers (a route event follows): no surface declaration, page payload or further act is owed for this page]` }
  }

  /** The machine holds the endpoint, so the machine makes the one GET a
   * caller would make to see whether the server answers, and the answer
   * enters the record as a route receipt: status and media type, or the
   * refusal — evidence, never a gate, and stale once the route moved on. */
  #probe(process: string, target: string, title?: string): void {
    if (!this.#deps.alive(process)) return
    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.#deps.routeProbeMs)
    const describe = (error: unknown): string => {
      const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined
      if (typeof cause?.code === "string") return cause.code
      if (error instanceof Error && error.name === "AbortError") return `no answer within ${this.#deps.routeProbeMs} ms`
      return error instanceof Error ? error.message : String(error)
    }
    void fetch(target, { method: "GET", redirect: "manual", signal: controller.signal })
      .then((response): RouteEvidence => {
        void response.body?.cancel().catch(() => undefined)
        const mediaType = response.headers.get("content-type")
        return { status: response.status, ...(mediaType === null ? {} : { mediaType }), ms: Date.now() - started }
      }, (error: unknown): RouteEvidence => ({ error: describe(error), ms: Date.now() - started }))
      .then((upstream) => {
        clearTimeout(timer)
        if (this.#deps.closing() || !this.#deps.alive(process) || this.#routes.get(process)?.target !== target) return
        this.#deps.deliver(process, { kind: "route", ...(title === undefined ? {} : { title }), upstream })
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

  /** Death disconnects: the registry forgets the process's route, a dead
   * address never shows again, and a pane's relay severs both wires. */
  forget(process: string): void {
    this.#routes.delete(process)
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

  /** Every pane relay severed, ahead of the sessions' own stop. */
  shutdown(): void {
    for (const process of [...this.#panes.keys()]) this.#endPane(process)
  }
}
