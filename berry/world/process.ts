import { randomBytes } from "node:crypto"
import type { Address } from "../memory/address.ts"
import type { Block, Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { INLINE_BYTES } from "../memory/quote.ts"
import type { Computer, ComputerLaunch, ComputerProcess } from "./computer.ts"
import { valueBytes } from "./files.ts"
import { PaneSession } from "./pane.ts"

/** The session's observation policy, chosen by the spawn's caller — the owner
 * of the process's meaning. `every` admits and wakes on every event (the
 * bounded default). `terminal` omits unselected stream noise from the causal
 * record and wakes on process end — and admits one answer after the machine's
 * own stdin write. `never` likewise omits stream noise and records terminal
 * state without waking. Omitted is not dropped: THE HOLD keeps unselected
 * stream output, bounded, and every selecting act on the session — an
 * awaited stdin (the empty-text pull first of all), the answer owed after
 * the machine's own write, the terminal — carries what stood as its prefix.
 * Explicit waits always carry what they select, and a live-route
 * declaration remains a control fact rather than being discarded as stream
 * noise. The policy rides the RECORDED launch, so revival restores it. */
export type SessionNotify = "every" | "terminal" | "never"

/** A pane ask on the recorded launch: this process presents as a real
 * browser pane on the glass, and the machine mints the drive capability
 * into its environment. Riding the launch, revival re-provisions it. */
export type SessionPane = Readonly<{ title: string }>

/** A process-owned HTTP route. `from` is one RFC 6901 JSON Pointer into a
 * complete JSON line on stdout. The recorded launch carries only this
 * selector and optional presentation metadata; the selected loopback URL is
 * an ephemeral capability held by the live session registry. Revival applies
 * the same selector to the restarted process's new output. */
export type SessionRoute = Readonly<{ from: string; title?: string; raise?: boolean }>

export type SessionLaunch =
  | Readonly<{ kind: "command"; command: string; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>
  | Readonly<{ kind: "bash"; command: string; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>
  | Readonly<{ kind: "program"; program: Address; bytes: Uint8Array; args: readonly string[]; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>

export type SessionNotice = Readonly<{ content: Content; wake: boolean }>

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
const routeDoor = (process: string): string => `/route/${encodeURIComponent(process)}/`
const evidenceText = (upstream: RouteEvidence): string => "error" in upstream
  ? `upstream did not answer: ${upstream.error} after ${upstream.ms} ms`
  : `upstream answered ${upstream.status}${upstream.mediaType === undefined ? "" : ` ${upstream.mediaType}`} in ${upstream.ms} ms`
export type SessionTerminal = "exit" | "lost" | "suspended"
export type SessionWait = "event" | "stdout" | "stderr" | "exit"
type SessionObservation = Readonly<{ content: Content; selected: boolean; outcome: "event" | "timeout" }>
export type SessionResult = Readonly<{ exitCode: number | null; signal: string | null; stdout: Uint8Array; stderr: Uint8Array }>
type LiveSession = Readonly<{ process: string; launch: Json }>
export type PreparedStop = Readonly<{
  terminal: SessionTerminal | "gone"
  commit(): void
  abandon(): void
}>

export type ComputerSessionsOptions = Readonly<{
  computer: Computer
  memory: Memory
  inlineBytes?: number
  defaultTimeoutMs?: number
  maxTimeoutMs?: number
  stopGraceMs?: number
  launchWindowMs?: number
  maxOutputBytes?: number
  /** THE HOLD's bound: how many bytes of unselected stream output one
   * session keeps for its next selecting act; older bytes fall off and are
   * counted on that receipt. */
  heldBytes?: number
  /** The machine door's own loopback base (http://127.0.0.1:<port>) —
   * composition-stated; the pane drive wire absolutizes against it. */
  door?: string
  /** Wall for the one GET the machine makes against a freshly published
   * route: the upstream's answer is the liveness evidence in the record. */
  routeProbeMs?: number
  /** THE SESSION CEILING (§12, a capacity): how many sessions may live at
   * once, read at each spawn from the standing declaration; absent means
   * no ceiling. Past it a spawn is refused and nothing is killed. */
  capacity?: () => number | undefined
}>

/** A capacity ceiling refused the act: the request did not happen, the
 * frame lives, and the message names the ceiling and the mending act. */
export class CapacityFault extends Error {}

/** What the upstream said to the machine's one GET, or why it said nothing. */
type RouteEvidence = Readonly<{ status: number; mediaType?: string; ms: number }> | Readonly<{ error: string; ms: number }>

type Delivery =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>
  | Readonly<{ kind: "lost" | "suspended" | "revived" }>
  | Readonly<{ kind: "route"; title?: string; upstream: RouteEvidence }>
  | Readonly<{ kind: "pane"; title: string }>

/** One awaited stdin capture: while it stands, the session's deliveries
 * hold here instead of entering the event road; the first accepted
 * delivery settles it with the whole observed prefix as content, and a
 * timeout or abort releases every held delivery back onto the road in
 * order — nothing is lost, nothing arrives twice. */
type CaptureState = {
  accepts: (delivery: Delivery) => boolean
  held: Delivery[]
  content?: Content
  observed?: Delivery
  /** frames the hold seeded into this capture, and what its bound had dropped */
  carried: number
  dropped: Dropped
  settle: (outcome: "event" | "timeout" | "aborted") => void
}

/** One bounded wait: the promise settles, the wall passes, or the wait is
 * aborted — the one spelling every process-termination watch races by. */
const settledWithin = (settled: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<"settled" | "timeout" | "aborted"> => {
  if (signal?.aborted === true) return Promise.resolve("aborted")
  return new Promise((resolve) => {
    let done = false
    const finish = (value: "settled" | "timeout" | "aborted"): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      resolve(value)
    }
    const abort = (): void => finish("aborted")
    const timer = setTimeout(() => finish("timeout"), ms)
    signal?.addEventListener("abort", abort, { once: true })
    void settled.then(() => finish("settled"))
  })
}

type SessionState = Readonly<{
  session: ProcessSession
  launch: SessionLaunch
  pending: Delivery[]
  waiters: Set<() => void>
}> & { announced: boolean; quiet: boolean; ended: boolean; chain: Promise<void>; sequence: number; capture: CaptureState | undefined; owed: boolean; held: Delivery[]; heldBytes: number; dropped: Dropped }

/** What THE HOLD's bound let fall: counted, never silent. */
type Dropped = Readonly<{ frames: number; bytes: number }>
const NOTHING_DROPPED: Dropped = { frames: 0, bytes: 0 }

type PaneLease = Readonly<{ session: PaneSession; title: string; raise: boolean }>

class ProcessSession {
  readonly #process: ComputerProcess
  readonly #deliver: (delivery: Delivery) => Promise<void>
  readonly #terminal: Promise<SessionTerminal>
  #resolveTerminal: ((terminal: SessionTerminal) => void) | undefined
  #stdinClosed = false
  #terminalSeen = false
  #suspending = false
  #deferTerminal = false
  #deferredTerminal: Delivery | undefined

  constructor(process: ComputerProcess, deliver: (delivery: Delivery) => Promise<void>) {
    this.#process = process
    this.#deliver = deliver
    this.#terminal = new Promise((resolve) => { this.#resolveTerminal = resolve })
  }

  async drive(): Promise<void> {
    try {
      for await (const event of this.#process.events()) {
        if (this.#terminalSeen) return
        if (event.kind === "exit") {
          if (this.#suspending) {
            await this.#finish({ kind: "suspended" }, "suspended")
          } else {
            await this.#finish(event, "exit")
          }
          return
        }
        await this.#deliver(event)
      }
      await this.#finish({ kind: "lost" }, "lost")
    } catch {
      if (this.#terminalSeen) return
      await this.#finish({ kind: "lost" }, "lost").catch(() => undefined)
    }
  }

  async write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    if (this.#stdinClosed || this.#terminalSeen) throw new Error("process stdin is closed")
    return this.#process.write(bytes, signal)
  }

  async close(): Promise<void> {
    if (this.#stdinClosed) return
    this.#stdinClosed = true
    await this.#process.close().catch(() => undefined)
  }

  async stop(graceMs: number, options: Readonly<{ suspending?: boolean; deferTerminal?: boolean }> = {}): Promise<SessionTerminal> {
    this.#suspending = options.suspending ?? false
    this.#deferTerminal = options.deferTerminal ?? false
    await this.close()
    if (!await this.terminalWithin(graceMs)) {
      await this.#process.stop()
      if (!await this.terminalWithin(graceMs)) {
        await this.#process.stop()
        if (!await this.terminalWithin(graceMs)) {
          await this.#finish({ kind: "lost" }, "lost").catch(() => undefined)
        }
      }
    }
    return this.#terminal
  }

  terminal(): Promise<SessionTerminal> {
    return this.#terminal
  }

  releaseTerminal(): void {
    this.#deferTerminal = false
    const delivery = this.#deferredTerminal
    this.#deferredTerminal = undefined
    if (delivery !== undefined) void this.#deliver(delivery).catch(() => undefined)
  }

  consumeTerminal(): void {
    this.#deferTerminal = false
    this.#deferredTerminal = undefined
  }

  async terminalWithin(ms: number): Promise<boolean> {
    return await settledWithin(this.#terminal, ms) === "settled"
  }

  async #finish(delivery: Delivery, terminal: SessionTerminal): Promise<void> {
    if (this.#terminalSeen) return
    this.#terminalSeen = true
    try {
      if (this.#deferTerminal) this.#deferredTerminal = delivery
      else await this.#deliver(delivery)
    } finally {
      this.#resolveTerminal?.(terminal)
    }
  }
}

/** The one reading of maybe-text bytes: strict UTF-8 or nothing — the
 * classifier every output projection shares (inline text vs payload). */
export const utf8Text = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

/** RFC 6901 is the standing selector for structured process output. Keeping
 * the spelling standard avoids inventing an application-specific readiness
 * grammar. */
export const jsonPointerSegments = (pointer: string): readonly string[] => {
  if (pointer === "") return []
  if (!pointer.startsWith("/")) throw new Error("route.from must be an RFC 6901 JSON Pointer")
  return pointer.slice(1).split("/").map((segment) => {
    if (/~(?:[^01]|$)/.test(segment)) throw new Error("route.from contains an invalid JSON Pointer escape")
    return segment.replaceAll("~1", "/").replaceAll("~0", "~")
  })
}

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

/** The sole owner of live Computer processes and their ordered drains. */
export class ComputerSessions {
  readonly #computer: Computer
  readonly #memory: Memory
  readonly #inline: number
  readonly #defaultTimeout: number
  readonly #maxTimeout: number
  readonly #grace: number
  readonly #launchWindow: number
  readonly #maxOutput: number
  readonly #heldBound: number
  readonly #door: string | undefined
  readonly #probeMs: number
  readonly #capacity: (() => number | undefined) | undefined
  readonly #lifetime = new AbortController()
  readonly #sessions = new Map<string, SessionState>()
  readonly #known = new Set<string>()
  readonly #routes = new Map<string, LiveRoute>()
  readonly #panes = new Map<string, PaneLease>()
  readonly #paneTokens = new Map<string, PaneSession>()
  #deliver: ((notice: SessionNotice) => void) | undefined
  #closing = false
  #heard = false

  constructor(options: ComputerSessionsOptions) {
    this.#computer = options.computer
    this.#memory = options.memory
    this.#inline = options.inlineBytes ?? INLINE_BYTES
    this.#defaultTimeout = options.defaultTimeoutMs ?? 30_000
    this.#maxTimeout = options.maxTimeoutMs ?? 300_000
    this.#grace = options.stopGraceMs ?? 2_000
    this.#launchWindow = options.launchWindowMs ?? 50
    this.#maxOutput = options.maxOutputBytes ?? 16 * 1024 * 1024
    this.#heldBound = options.heldBytes ?? 64_000
    this.#door = options.door
    this.#probeMs = options.routeProbeMs ?? 3_000
    this.#capacity = options.capacity
    const optionsToCheck = {
      inlineBytes: this.#inline,
      defaultTimeoutMs: this.#defaultTimeout,
      maxTimeoutMs: this.#maxTimeout,
      stopGraceMs: this.#grace,
      launchWindowMs: this.#launchWindow,
      maxOutputBytes: this.#maxOutput,
      heldBytes: this.#heldBound,
    }
    for (const [name, value] of Object.entries(optionsToCheck)) {
      if (!Number.isSafeInteger(value) || value < (name === "inlineBytes" || name === "launchWindowMs" || name === "heldBytes" ? 0 : 1)) throw new Error(`${name} is invalid`)
    }
    if (this.#maxTimeout < this.#defaultTimeout) throw new Error("maxTimeoutMs must be no less than defaultTimeoutMs")
  }

  connect(deliver: (notice: SessionNotice) => void): void {
    if (this.#deliver !== undefined) throw new Error("ComputerSessions is already connected")
    this.#deliver = deliver
  }

  name(output: Address, at: number): string {
    if (!Number.isSafeInteger(at) || at < 0) throw new Error("process slot is invalid")
    return `process:${output.digest}:${at}`
  }

  describe(launch: SessionLaunch): Json {
    const notify = launch.notify === undefined ? {} : { notify: launch.notify }
    const pane = launch.pane === undefined ? {} : { pane: { title: launch.pane.title } }
    const route = launch.route === undefined ? {} : { route: { from: launch.route.from, ...(launch.route.title === undefined ? {} : { title: launch.route.title }), ...(launch.route.raise === undefined ? {} : { raise: launch.route.raise }) } }
    if (launch.kind === "command" || launch.kind === "bash") {
      return { kind: launch.kind, command: launch.command, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...notify, ...pane, ...route }
    }
    return { kind: "program", program: launch.program.value, args: [...launch.args], ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...notify, ...pane, ...route }
  }

  async open(process: string, launch: SessionLaunch, restored = false, sequence = 0): Promise<"running" | "exited"> {
    if (this.#sessions.has(process)) throw new Error(`process ${process} is already live`)
    if (this.#closing) throw new Error("computer sessions are closing")
    if (this.#deliver === undefined) throw new Error("ComputerSessions is not connected")
    // THE CAPACITY LAW: a revived session is already counted in the record;
    // a fresh spawn past the ceiling is refused, named, and nothing dies
    const ceiling = restored ? undefined : this.#capacity?.()
    if (ceiling !== undefined && this.#sessions.size >= ceiling) {
      const live = [...this.#sessions.keys()].join(", ") || "none"
      throw new CapacityFault(`capacity: ${this.#sessions.size} live sessions of ${ceiling} (${live}); stop one before spawning another`)
    }
    // THE ONE ENTRANCE of a pane: provisioned before exec, the drive
    // capability minted into the program's environment alone — never a
    // block, never stdout — so the record cannot carry it. Revival
    // passes here again and re-provisions with a fresh capability.
    const wire = launch.pane === undefined ? undefined : this.#provisionPane(process, launch.pane)
    let external: ComputerProcess
    try {
      external = await this.#computer.spawn(this.#external(launch, wire), this.#lifetime.signal)
    } catch (error) {
      this.#endPane(process)
      throw error
    }
    const pending: Delivery[] = []
    let state!: SessionState
    const session = new ProcessSession(external, async (delivery) => this.#receive(process, state, delivery))
    state = { session, launch, pending, waiters: new Set(), announced: restored, quiet: restored && !this.#heard, ended: false, chain: Promise.resolve(), sequence, capture: undefined, owed: false, held: [], heldBytes: 0, dropped: NOTHING_DROPPED }
    this.#sessions.set(process, state)
    this.#known.add(process)
    if (restored) this.#enqueue(process, state, { kind: "revived" })
    void session.drive().finally(() => {
      state.ended = true
      // death disconnects: the registry forgets, a dead address never
      // shows again, and a pane's relay severs both wires
      this.#routes.delete(process)
      this.#endPane(process)
      this.#wake(state)
      if (state.announced) this.#retire(process, state)
    })
    const exited = this.#launchWindow > 0 && await session.terminalWithin(this.#launchWindow)
    return exited ? "exited" : "running"
  }

  commit(process: string): void {
    const state = this.#required(process, false)
    if (state.announced) return
    state.announced = true
    for (const delivery of state.pending.splice(0)) this.#enqueue(process, state, delivery)
    if (state.ended) this.#retire(process, state)
  }

  async abandon(process: string): Promise<void> {
    const state = this.#sessions.get(process)
    if (state === undefined) return
    state.pending.splice(0)
    this.#routes.delete(process)
    this.#endPane(process)
    await state.session.stop(this.#grace).catch(() => "lost")
    this.#sessions.delete(process)
  }

  /** An explicitly awaited observation is carried by the spawn receipt
   * instead of racing that receipt as a second World input (§10). */
  /** The wall an awaited event actually waits under: the asked wall or the
   * default, never above the maximum. */
  wall(timeoutMs?: number): number {
    return Math.min(timeoutMs ?? this.#defaultTimeout, this.#maxTimeout)
  }

  async waitForEvent(process: string, waitFor: SessionWait, timeoutMs?: number, signal?: AbortSignal): Promise<SessionObservation> {
    const state = this.#required(process, false)
    if (state.announced) throw new Error("only an uncommitted spawn can await its first event")
    const timeout = Math.min(timeoutMs ?? this.#defaultTimeout, this.#maxTimeout)
    const accepts = ComputerSessions.#accepts(waitFor)
    const verdict = await this.#waitForPending(state, accepts, timeout, signal)
    if (verdict === "aborted") throw new DOMException("spawn interrupted", "AbortError")
    // A quiet wall is an outcome, never the session's death — the same law
    // the awaited stdin settles by: the session stands and its later output
    // follows the launch's observation policy (a live model read the killed
    // spawn as "shells are unavailable" and gave up the task).
    if (verdict === "timeout") return { content: [], selected: false, outcome: "timeout" }
    const through = state.pending.findIndex(accepts)
    if (through < 0) throw new Error("process ended without the requested observable event")
    const observed = state.pending[through]
    if (observed === undefined) throw new Error("process observation disappeared")
    return {
      content: state.pending.splice(0, through + 1).flatMap((delivery) => this.#notice(process, state, state.sequence++, delivery)),
      selected: waitFor === "event" || observed.kind === waitFor,
      outcome: "event",
    }
  }

  async write(process: string, bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    const state = this.#required(process)
    const written = await state.session.write(bytes, signal)
    if (state.launch.notify === "terminal") state.owed = true
    return written
  }

  /** The spawn contract's awaited event, completed to stdin: the write
   * lands, then the observed prefix through the first accepted event is
   * consumed from the stream and carried by this result — one physical
   * event keeps one computational receipt, and the writer reads its
   * answer without a second pass (a live model burned an empty
   * `processes` tick per command just to absorb its own echo). The
   * capture arms BEFORE the write so the answer cannot slip past; on
   * timeout or abort every held delivery flows back onto the ordinary
   * event road in order. */
  async writeAwaiting(process: string, bytes: Uint8Array, waitFor: SessionWait, timeoutMs?: number, signal?: AbortSignal): Promise<Readonly<{ written: number; outcome: "event" | "timeout"; selected: boolean; content: Content; held: number; dropped: Dropped }>> {
    const state = this.#required(process)
    if (!state.announced) throw new Error("await stdin only on a committed session; an uncommitted spawn awaits through its own result")
    if (state.capture !== undefined) throw new Error("one awaited stdin at a time on a session")
    const timeout = Math.min(timeoutMs ?? this.#defaultTimeout, this.#maxTimeout)
    const accepts = ComputerSessions.#accepts(waitFor)
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    let settled = false
    let capture!: CaptureState
    const outcome = new Promise<"event" | "timeout" | "aborted">((resolve) => {
      capture = {
        accepts,
        held: [],
        carried: 0,
        dropped: NOTHING_DROPPED,
        // settle runs INSIDE the session's serial chain, so numbering
        // the consumed prefix here keeps sequence order exact
        settle: (verdict) => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort)
          state.capture = undefined
          if (verdict === "event") {
            capture.content = capture.held.splice(0).flatMap((delivery) => this.#notice(process, state, state.sequence++, delivery))
          } else {
            for (const delivery of capture.held.splice(0)) this.#deliverNotice(process, state, delivery)
          }
          resolve(verdict)
        },
      }
      state.capture = capture
      // a late settle joins the chain, so deliveries already queued keep
      // their place ahead of the release
      const finishOnChain = (verdict: "timeout" | "aborted"): void => {
        state.chain = state.chain.then(() => capture.settle(verdict))
      }
      timer = setTimeout(() => finishOnChain("timeout"), timeout)
      onAbort = () => finishOnChain("aborted")
      signal?.addEventListener("abort", onAbort, { once: true })
      if (signal?.aborted === true) finishOnChain("aborted")
    })
    // THE HOLD rides first: what the policy kept since the last selecting act
    // is this observation's prefix. The pull — an empty write — is answered
    // by the hold itself when a held frame is of the selected kind; a real
    // write's answer is only what follows it, the hold merely leading.
    const pull = bytes.length === 0
    const standing = this.#release(state)
    capture.dropped = standing.dropped
    for (const [at, frame] of standing.frames.entries()) {
      capture.held.push(frame)
      capture.carried += 1
      if (pull && accepts(frame)) {
        for (const rest of standing.frames.slice(at + 1)) this.#hold(state, rest)
        capture.observed = frame
        capture.settle("event")
        break
      }
    }
    let written: number
    try {
      written = await state.session.write(bytes, signal)
      if (state.launch.notify === "terminal") state.owed = true
    } catch (error) {
      state.chain = state.chain.then(() => capture.settle("aborted"))
      await outcome
      throw error
    }
    const verdict = await outcome
    if (verdict === "aborted") throw new DOMException("stdin interrupted", "AbortError")
    return {
      written,
      outcome: verdict,
      selected: verdict === "event" && (waitFor === "event" || capture.observed?.kind === waitFor),
      content: verdict === "event" ? capture.content ?? [] : [],
      held: verdict === "event" ? capture.carried : 0,
      dropped: verdict === "event" ? capture.dropped : NOTHING_DROPPED,
    }
  }

  async close(process: string): Promise<void> {
    await this.#required(process).session.close()
  }

  async prepareStop(process: string): Promise<PreparedStop> {
    const state = this.#sessions.get(process)
    if (state === undefined || !state.announced) {
      if (this.#known.has(process)) return { terminal: "gone", commit: () => undefined, abandon: () => undefined }
      throw new Error(`no process named ${process}; live processes: ${[...this.#sessions.keys()].join(", ") || "none"}`)
    }
    const terminal = await state.session.stop(this.#grace, { deferTerminal: true })
    if (terminal === "lost") this.#sessions.delete(process)
    let settled = false
    return {
      terminal,
      commit: () => {
        if (settled) return
        settled = true
        state.session.consumeTerminal()
      },
      abandon: () => {
        if (settled) return
        settled = true
        state.session.releaseTerminal()
      },
    }
  }

  live(): readonly LiveSession[] {
    return [...this.#sessions.entries()].filter(([, state]) => state.announced).map(([process, state]) => ({ process, launch: this.describe(state.launch) }))
  }

  heard(): void {
    this.#heard = true
    for (const state of this.#sessions.values()) state.quiet = false
  }

  quiet(): boolean {
    return this.#sessions.size === 0
  }

  async shutdown(): Promise<void> {
    if (this.#closing) return
    this.#closing = true
    for (const process of [...this.#panes.keys()]) this.#endPane(process)
    await Promise.all([...this.#sessions.values()].map((state) => state.session.stop(this.#grace, { suspending: true }).catch(() => "lost")))
    await Promise.all([...this.#sessions.values()].map((state) => state.chain.catch(() => undefined)))
    this.#lifetime.abort()
  }

  async run(launch: SessionLaunch, options: Readonly<{ input?: string; timeoutMs?: number; signal?: AbortSignal }>): Promise<SessionResult> {
    const timeout = Math.min(options.timeoutMs ?? this.#defaultTimeout, this.#maxTimeout)
    const lifetime = new AbortController()
    const external = await this.#computer.spawn(this.#external(launch), lifetime.signal)
    const stdout: Uint8Array[] = []
    const stderr: Uint8Array[] = []
    let size = 0
    let exit: Readonly<{ code: number | null; signal: string | null }> | undefined
    let failure: Error | undefined
    const session = new ProcessSession(external, async (delivery) => {
      if (delivery.kind === "stdout" || delivery.kind === "stderr") {
        size += delivery.bytes.length
        if (size > this.#maxOutput) {
          failure = new Error("computer output limit exceeded")
          throw failure
        }
        const target = delivery.kind === "stdout" ? stdout : stderr
        target.push(delivery.bytes)
      } else if (delivery.kind === "exit") {
        exit = { code: delivery.code, signal: delivery.signal }
      }
    })
    const driven = session.drive()
    const bytes = new TextEncoder().encode(options.input ?? "")
    try {
      await session.write(bytes, options.signal)
      await session.close()
      const verdict = await settledWithin(session.terminal(), timeout, options.signal)
      if (verdict !== "settled") {
        await session.stop(this.#grace)
        if (verdict === "aborted") throw new DOMException("computer request aborted", "AbortError")
        // The fault teaches at the point of failure: the bound is on
        // foreground WAITING, and the lawful gesture for a command that
        // outlives it already exists — the background session. The captured
        // tail is evidence the process was alive, so the caller reasons
        // from its output instead of retrying the same bound larger.
        const tail = (chunks: readonly Uint8Array[]): string => {
          const text = new TextDecoder().decode(Buffer.concat(chunks))
          return text.length > 400 ? `…${text.slice(-400)}` : text
        }
        const out = tail(stdout)
        const err = tail(stderr)
        throw new Error(
          `computer run stopped at its ${timeout}ms foreground bound and the process was terminated. `
          + `A command that outlives the bound belongs in the background: re-run it with background true (bash) or spawn — `
          + `it then keeps running as a named process whose recorded notify policy selects later observations `
          + `(routine server telemetry belongs on notify "terminal"; use "every" only when every event is computational input).`
          + `${out === "" ? "" : `\nstdout tail: ${out}`}${err === "" ? "" : `\nstderr tail: ${err}`}`,
        )
      }
      await driven
      if (failure !== undefined) throw failure
      if (exit === undefined) throw new Error("computer process ended without an exit event")
      return { exitCode: exit.code, signal: exit.signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }
    } finally {
      lifetime.abort()
    }
  }

  /** Power-on restores the record's live set: a session with a recorded
   * launch and no recorded death was alive when the record last spoke,
   * so it launches again — how the last power ended (a graceful sleep,
   * a hard crash) is the host's biography, never the session's death.
   * Death has exactly its recorded spellings: an exit or lost event on
   * the event road or consumed into a spawn/stdin receipt, or a stop's
   * committed terminal. Names never reuse, so death needs no order. */
  restore(blocks: readonly Block[]): void {
    const launches = new Map<string, SessionLaunch>()
    const dead = new Set<string>()
    const sequences = new Map<string, number>()
    for (const block of blocks) {
      const result = block.body.kind === "result"
      if (!result && !(block.body.kind === "input" && block.provenance === "process")) continue
      for (const part of block.content) {
        if (part.kind !== "json" || !CanonicalCodec.isRecord(part.value)) continue
        const value = part.value
        const process = value["process"]
        if (typeof process !== "string") continue
        if (result && value["ok"] === true) {
          const launch = this.#restoreLaunch(value["launch"], block)
          if (launch !== undefined) {
            launches.set(process, launch)
            this.#known.add(process)
          }
        }
        const spoken = value["event"] ?? value["terminal"]
        if (spoken === "exit" || spoken === "lost" || spoken === "gone") dead.add(process)
        if (Number.isSafeInteger(value["sequence"]) && (value["sequence"] as number) >= 0) {
          sequences.set(process, Math.max(sequences.get(process) ?? 0, (value["sequence"] as number) + 1))
        }
      }
    }
    for (const [process, launch] of launches) {
      if (dead.has(process)) continue
      void this.open(process, launch, true, sequences.get(process) ?? 0).catch(() => undefined)
    }
  }

  async #receive(process: string, state: SessionState, delivery: Delivery): Promise<void> {
    if (!state.announced) {
      state.pending.push(delivery)
      this.#wake(state)
      return
    }
    this.#enqueue(process, state, delivery)
    await state.chain
  }

  #enqueue(process: string, state: SessionState, delivery: Delivery): void {
    state.chain = state.chain.then(() => {
      const capture = state.capture
      if (capture !== undefined) {
        capture.held.push(delivery)
        if (capture.accepts(delivery)) {
          capture.observed = delivery
          capture.settle("event")
        }
        return
      }
      this.#deliverNotice(process, state, delivery)
    })
  }

  #deliverNotice(process: string, state: SessionState, delivery: Delivery): void {
    // Admission and wake are one caller-owned policy. Output that no future
    // transition selected is not computational history: appending a server's
    // access log every poll would make presentation traffic the machine state.
    // Explicit spawn/stdin captures bypass this road and therefore retain the
    // exact observed prefix regardless of policy.
    const policy = state.launch.notify ?? "every"
    const stream = delivery.kind === "stdout" || delivery.kind === "stderr"
    const owed = policy === "terminal" && stream && state.owed
    if (stream && policy !== "every" && !owed) {
      // A route declaration is a control-plane fact even on a quiet stream. It
      // changes the live registry and its redacted marker must stand in the
      // record; ordinary stdout/stderr has no such effect and is omitted.
      const declaration = delivery.kind === "stdout" ? this.#routeNotice(process, state, delivery.bytes) : undefined
      if (declaration !== undefined) {
        this.#deliver?.({ content: declaration, wake: false })
        return
      }
      // THE HOLD: omitted is not dropped. Output no transition selected is
      // not history yet; it stands, bounded, for the session's next
      // selecting act (a live model burned six cycles re-deriving a line
      // its own policy had thrown away).
      this.#hold(state, delivery)
      return
    }
    // Every selecting act carries the hold as its prefix — the owed answer,
    // the terminal — so the record keeps observed order; the machine's own
    // route evidence selects nothing and carries nothing.
    const prefix = delivery.kind === "route" || delivery.kind === "pane" ? [] : this.#prefix(process, state)
    const notice = [...prefix, ...this.#notice(process, state, state.sequence++, delivery)]
    // THE WRITE DEBT: a written-to terminal-policy session owes one waking
    // answer. An in-band capture may have carried only the command's echo, so
    // the debt survives it and rides this road. Route evidence is an event
    // like any other under the observation policy: `every` wakes on it — a
    // model that published and halted to wait for the upstream's answer
    // meets it — `terminal` and `never` record it quietly; a pane's first
    // attach wakes nobody, the glass raises the tab on that fact.
    const wakes = delivery.kind === "pane"
      ? false
      : delivery.kind === "route"
        ? policy === "every"
        : policy === "every" || (policy === "terminal" && (!stream || state.owed))
    const wake = !this.#closing && !state.quiet && wakes
    if (wake && stream) state.owed = false
    this.#deliver?.({ content: notice, wake })
  }

  /** Keep one unselected stream frame for the session's next selecting act.
   * Adjacent frames of one stream coalesce — chunk boundaries are pipe
   * accidents, not events — and the bound lets the oldest bytes fall,
   * counted, cut at a line so what stands still reads as text. */
  #hold(state: SessionState, delivery: Delivery): void {
    if (!("bytes" in delivery)) return
    const last = state.held[state.held.length - 1]
    if (last !== undefined && "bytes" in last && last.kind === delivery.kind) {
      const joined = new Uint8Array(last.bytes.length + delivery.bytes.length)
      joined.set(last.bytes, 0)
      joined.set(delivery.bytes, last.bytes.length)
      state.held[state.held.length - 1] = { kind: last.kind, bytes: joined }
    } else {
      state.held.push(delivery)
    }
    state.heldBytes += delivery.bytes.length
    while (state.heldBytes > this.#heldBound) {
      const oldest = state.held[0]
      if (oldest === undefined || !("bytes" in oldest)) break
      const excess = state.heldBytes - this.#heldBound
      if (oldest.bytes.length <= excess) {
        state.held.shift()
        state.heldBytes -= oldest.bytes.length
        state.dropped = { frames: state.dropped.frames + 1, bytes: state.dropped.bytes + oldest.bytes.length }
        continue
      }
      const newline = oldest.bytes.indexOf(10, excess)
      const cut = newline < 0 || newline + 1 >= oldest.bytes.length ? excess : newline + 1
      state.held[0] = { kind: oldest.kind, bytes: oldest.bytes.slice(cut) }
      state.heldBytes -= cut
      state.dropped = { frames: state.dropped.frames, bytes: state.dropped.bytes + cut }
    }
  }

  /** Take the hold whole, in order, and what its bound dropped; the hold is empty after. */
  #release(state: SessionState): Readonly<{ frames: readonly Delivery[]; dropped: Dropped }> {
    const frames = state.held.splice(0)
    const dropped = state.dropped
    state.heldBytes = 0
    state.dropped = NOTHING_DROPPED
    return { frames, dropped }
  }

  /** The hold as the prefix of one notice on the event road: its frames
   * numbered now, led by the count of what fell off the bound. */
  #prefix(process: string, state: SessionState): Content {
    const standing = this.#release(state)
    if (standing.frames.length === 0 && standing.dropped.bytes === 0) return []
    return [
      ...(standing.dropped.bytes === 0 ? [] : [{ kind: "text" as const, text: `[${standing.dropped.bytes} bytes of held output in ${standing.dropped.frames} frames fell off the ${this.#heldBound}-byte hold before this prefix]\n` }]),
      ...standing.frames.flatMap((frame) => this.#notice(process, state, state.sequence++, frame)),
    ]
  }

  /** Scan a suppressed stdout frame only for the live-route control language.
   * Returning undefined proves the bytes had no machine-visible effect. */
  #routeNotice(process: string, state: SessionState, bytes: Uint8Array): Content | undefined {
    const text = utf8Text(bytes)
    if (text === undefined) return undefined
    const controls = text.split("\n").flatMap((line) => {
      const scanned = this.#scanRoutes(process, state.launch, line)
      return scanned === line ? [] : [scanned]
    })
    if (controls.length === 0) return undefined
    const sequence = state.sequence++
    return [
      { kind: "json", value: { process, sequence, event: "stdout", bytes: bytes.length } },
      { kind: "text", text: `${controls.join("\n")}\n` },
    ]
  }

  /** Resolve one private upstream by its owning process. */
  route(process: string): LiveRoute | undefined {
    return this.#routes.get(process)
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

  /** A route is either declared by the program with one exact control line or
   * selected from arbitrary structured launcher output by the launch's RFC
   * 6901 pointer. In both cases the upstream is replaced before admission. */
  #scanRoutes(process: string, launch: SessionLaunch, text: string): string {
    if (launch.route === undefined && !text.includes('"route"')) return text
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
      const policy = launch.route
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
    const state = this.#sessions.get(process)
    if (state === undefined) return
    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.#probeMs)
    const describe = (error: unknown): string => {
      const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined
      if (typeof cause?.code === "string") return cause.code
      if (error instanceof Error && error.name === "AbortError") return `no answer within ${this.#probeMs} ms`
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
        if (this.#closing || state.ended || this.#routes.get(process)?.target !== target) return
        void this.#receive(process, state, { kind: "route", ...(title === undefined ? {} : { title }), upstream })
      })
  }

  #retire(process: string, state: SessionState): void {
    void state.chain.then(
      () => this.#sessions.delete(process),
      () => this.#sessions.delete(process),
    )
  }

  #wake(state: SessionState): void {
    const waiters = [...state.waiters]
    state.waiters.clear()
    for (const wake of waiters) wake()
  }

  #waitForPending(state: SessionState, accepts: (delivery: Delivery) => boolean, timeout: number, signal?: AbortSignal): Promise<"event" | "timeout" | "aborted"> {
    if (state.pending.some(accepts)) return Promise.resolve("event")
    if (signal?.aborted === true) return Promise.resolve("aborted")
    return new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (value: "event" | "timeout" | "aborted"): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        state.waiters.delete(changed)
        signal?.removeEventListener("abort", abort)
        resolve(value)
      }
      const changed = (): void => {
        if (state.pending.some(accepts)) finish("event")
        else state.waiters.add(changed)
      }
      const abort = (): void => finish("aborted")
      timer = setTimeout(() => finish("timeout"), timeout)
      state.waiters.add(changed)
      signal?.addEventListener("abort", abort, { once: true })
      if (state.pending.some(accepts)) changed()
    })
  }

  #notice(process: string, state: SessionState, sequence: number, delivery: Delivery): Content {
    if (delivery.kind === "exit") return [{ kind: "json", value: { process, sequence, event: "exit", code: delivery.code, signal: delivery.signal } }]
    if (delivery.kind === "lost" || delivery.kind === "suspended" || delivery.kind === "revived") return [{ kind: "json", value: { process, sequence, event: delivery.kind } }]
    if (delivery.kind === "route") {
      const door = routeDoor(process)
      return [
        { kind: "json", value: { process, sequence, event: "route", door, ...(delivery.title === undefined ? {} : { title: delivery.title }), upstream: delivery.upstream } },
        { kind: "text", text: `[live route${delivery.title === undefined ? "" : ` "${delivery.title}"`} at ${door} — ${evidenceText(delivery.upstream)}; the glass raises its live tab: the operator sees this page now, and no surface declaration, browser, fetch, screenshot or further act presents it better]\n` },
      ]
    }
    if (delivery.kind === "pane") {
      return [
        { kind: "json", value: { process, sequence, event: "pane", title: delivery.title } },
        { kind: "text", text: `[pane "${delivery.title}" is driven — the program attached its drive wire and the glass raises the tab]\n` },
      ]
    }
    if (!("bytes" in delivery)) throw new Error("unknown process delivery")
    let text = utf8Text(delivery.bytes)
    if (text !== undefined && delivery.kind === "stdout") text = this.#scanRoutes(process, state.launch, text)
    if (text !== undefined && !this.#routes.has(process) && LOOPBACK_ADDRESS.test(text)) text = `${text}${text.endsWith("\n") ? "" : "\n"}${UNPUBLISHED_ADDRESS}\n`
    if (text !== undefined) text = this.conceal(text)
    if (text !== undefined && delivery.bytes.length <= this.#inline) {
      return [
        { kind: "json", value: { process, sequence, event: delivery.kind, bytes: delivery.bytes.length } },
        { kind: "text", text },
      ]
    }
    // past the inline bound the frame rests once as an addressed value: a
    // text frame is quoted so it reads in place under its address, any
    // other frame is named by its descriptor
    if (text !== undefined) {
      const quoted = Payload.fromBytes(this.#memory, new TextEncoder().encode(text), "text/plain", "process")
      return [
        { kind: "json", value: { process, sequence, event: delivery.kind, bytes: delivery.bytes.length } },
        { kind: "quote", block: quoted.descriptor },
      ]
    }
    const payload = Payload.fromBytes(this.#memory, delivery.bytes, "application/octet-stream", "process")
    return [
      { kind: "json", value: { process, sequence, event: delivery.kind, bytes: delivery.bytes.length, payload: payload.descriptor.value } },
      { kind: "block", block: payload.descriptor },
    ]
  }

  #external(launch: SessionLaunch, wire?: string): ComputerLaunch {
    const environment = wire === undefined ? {} : { environment: { BERRY_PANE_WIRE: wire } }
    if (launch.kind === "program") {
      return { kind: "program", bytes: launch.bytes, args: launch.args, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...environment }
    }
    return { kind: launch.kind, command: launch.command, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...environment }
  }

  /** Provision the pane relay for one process: mint the drive token,
   * register the session, and answer the absolute drive wire. The token
   * lives in the register and the program's environment alone. */
  #provisionPane(process: string, pane: SessionPane): string {
    if (this.#door === undefined) throw new Error("a pane view needs the machine door — this composition stated none")
    this.#endPane(process)
    let token = randomBytes(24).toString("hex")
    while (this.#paneTokens.has(token)) token = randomBytes(24).toString("hex")
    const title = pane.title.slice(0, 64)
    // THE PANE'S EVIDENCE, the probe's twin: the first drive attach is the
    // moment the view stands, and it enters the record as a pane event
    // that wakes nobody — the glass raises the tab on that fact.
    const session = new PaneSession(process, undefined, () => {
      const state = this.#sessions.get(process)
      if (state === undefined || state.ended || this.#closing) return
      void this.#receive(process, state, { kind: "pane", title })
    })
    this.#panes.set(process, { session, title, raise: true })
    this.#paneTokens.set(token, session)
    return `${this.#door.replace(/^http/, "ws")}/attach/${token}`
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

  paneByToken(token: string): PaneSession | undefined {
    return this.#paneTokens.get(token)
  }

  paneByProcess(process: string): PaneSession | undefined {
    return this.#panes.get(process)?.session
  }

  #required(process: string, announced = true): SessionState {
    const state = this.#sessions.get(process)
    if (state === undefined || (announced && !state.announced)) {
      // the fault anchors: the names that do stand (a live model mistyped
      // one hex digit of a 64-digit name and had to guess what it meant)
      const live = [...this.#sessions.entries()].filter(([, held]) => held.announced).map(([name]) => name)
      throw new Error(`no live process named ${process}; live processes: ${live.length === 0 ? "none" : live.join(", ")}`)
    }
    return state
  }

  #restoreLaunch(value: Json | undefined, result: Block): SessionLaunch | undefined {
    if (!CanonicalCodec.isRecord(value) || typeof value["kind"] !== "string") return undefined
    const cwd = typeof value["cwd"] === "string" ? value["cwd"] : undefined
    const spoken = value["notify"]
    const notify: { notify?: SessionNotify } = spoken === "every" || spoken === "terminal" || spoken === "never" ? { notify: spoken } : {}
    // The recorded pane ask revives with the launch; provision then
    // mints a FRESH capability — the reservation is never weakened.
    const asked = value["pane"]
    const pane: { pane?: SessionPane } = CanonicalCodec.isRecord(asked) && typeof asked["title"] === "string" ? { pane: { title: asked["title"] } } : {}
    const routed = value["route"]
    let route: { route?: SessionRoute } = {}
    if (CanonicalCodec.isRecord(routed) && typeof routed["from"] === "string") {
      try {
        jsonPointerSegments(routed["from"])
        const title = typeof routed["title"] === "string" && routed["title"] !== "" ? routed["title"].slice(0, 64) : undefined
        const raise = typeof routed["raise"] === "boolean" ? routed["raise"] : undefined
        route = { route: { from: routed["from"], ...(title === undefined ? {} : { title }), ...(raise === undefined ? {} : { raise }) } }
      } catch {
        route = {}
      }
    }
    if (value["kind"] === "command" && typeof value["command"] === "string") {
      return { kind: "command", command: value["command"], ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
    }
    if (value["kind"] === "bash" && typeof value["command"] === "string") {
      return { kind: "bash", command: value["command"], ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
    }
    if (value["kind"] !== "program" || typeof value["program"] !== "string" || !Array.isArray(value["args"]) || !value["args"].every((held) => typeof held === "string")) return undefined
    const program = result.parents.find((parent) => parent.value === value["program"])
    if (program === undefined) return undefined
    const bytes = valueBytes(this.#memory, program)
    return bytes === undefined ? undefined : { kind: "program", program, bytes, args: value["args"] as readonly string[], ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
  }

  /** The accepted-event class of one awaited observation: the selected
   * stream kind, or any terminal — a terminal always settles the wait. */
  static #accepts(waitFor: SessionWait): (delivery: Delivery) => boolean {
    return (delivery) => delivery.kind !== "route" && delivery.kind !== "pane" && (waitFor === "event" || delivery.kind === waitFor || delivery.kind === "exit" || delivery.kind === "lost" || delivery.kind === "suspended")
  }

}
