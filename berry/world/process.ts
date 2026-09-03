import type { Address } from "../memory/address.ts"
import type { Block, Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import type { LogPort } from "../processor/port.ts"
import { INLINE_BYTES } from "../memory/quote.ts"
import type { Computer, ComputerProcess } from "./computer.ts"
import type { SessionLaunch } from "./launch.ts"
import { describeLaunch, externalLaunch, restoreLaunch } from "./launch.ts"
import type { LiveRoute, LiveView } from "./registry.ts"
import { evidenceText, LiveRegistry, presentable, routeDoor } from "./registry.ts"
import type { PaneSession } from "./pane.ts"
import type { Delivery, SessionTerminal } from "./session.ts"
import { ProcessSession, settledWithin, utf8Text } from "./session.ts"

export type SessionNotice = Readonly<{ content: Content; wake: boolean }>
export type SessionWait = "event" | "stdout" | "stderr" | "exit"
export type SessionObservation = Readonly<{ content: Content; selected: boolean; ended: boolean; outcome: "event" | "timeout" }>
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
  /** Diagnostics: the session mechanism's transitions on the `session`
   * channel — opened, waited, admitted or held, ended — so a tape's
   * silence can be read beside the machine's own account of it. */
  log?: LogPort
}>

/** A capacity ceiling refused the act: the request did not happen, the
 * frame lives, and the message names the ceiling and the mending act. */
export class CapacityFault extends Error {}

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

type SessionState = Readonly<{
  session: ProcessSession
  launch: SessionLaunch
  pending: Delivery[]
  waiters: Set<() => void>
}> & { announced: boolean; quiet: boolean; ended: boolean; chain: Promise<void>; sequence: number; capture: CaptureState | undefined; owed: boolean; held: Delivery[]; heldBytes: number; dropped: Dropped }

/** What THE HOLD's bound let fall: counted, never silent. */
type Dropped = Readonly<{ frames: number; bytes: number }>
const NOTHING_DROPPED: Dropped = { frames: 0, bytes: 0 }

/** A session's end on its road, under every spelling. */
const isTerminal = (delivery: Delivery): boolean => delivery.kind === "exit" || delivery.kind === "lost" || delivery.kind === "suspended"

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
  readonly #capacity: (() => number | undefined) | undefined
  readonly #lifetime = new AbortController()
  readonly #sessions = new Map<string, SessionState>()
  readonly #known = new Set<string>()
  readonly #registry: LiveRegistry
  readonly #log: LogPort | undefined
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
    this.#capacity = options.capacity
    this.#log = options.log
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
    this.#registry = new LiveRegistry({
      door: options.door,
      routeProbeMs: options.routeProbeMs ?? 3_000,
      deliver: (process, delivery) => {
        const state = this.#sessions.get(process)
        if (state !== undefined) void this.#receive(process, state, delivery)
      },
      alive: (process) => {
        const state = this.#sessions.get(process)
        return state !== undefined && !state.ended
      },
      closing: () => this.#closing,
      ...(options.log === undefined ? {} : { log: options.log }),
    })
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
    return describeLaunch(launch)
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
      this.#log?.warn("session_refused", { process, ceiling, live: this.#sessions.size })
      throw new CapacityFault(`capacity: ${this.#sessions.size} live sessions of ${ceiling} (${live}); stop one before spawning another`)
    }
    // THE ONE ENTRANCE of a pane: provisioned before exec, the drive
    // capability minted into the program's environment alone — never a
    // block, never stdout — so the record cannot carry it. Revival
    // passes here again and re-provisions with a fresh capability.
    const wire = launch.pane === undefined ? undefined : this.#registry.provision(process, launch.pane)
    let external: ComputerProcess
    try {
      external = await this.#computer.spawn(externalLaunch(launch, wire), this.#lifetime.signal)
    } catch (error) {
      this.#registry.forget(process)
      throw error
    }
    const pending: Delivery[] = []
    let state!: SessionState
    const session = new ProcessSession(external, async (delivery) => this.#receive(process, state, delivery))
    state = { session, launch, pending, waiters: new Set(), announced: restored, quiet: restored && !this.#heard, ended: false, chain: Promise.resolve(), sequence, capture: undefined, owed: false, held: [], heldBytes: 0, dropped: NOTHING_DROPPED }
    this.#sessions.set(process, state)
    this.#known.add(process)
    this.#log?.info("session_opened", {
      process,
      kind: launch.kind,
      ...(launch.kind === "program" ? { program: launch.program.value, args: launch.args } : { command: launch.command }),
      notify: launch.notify ?? "every",
      ...(launch.route === undefined ? {} : { route: "url" in launch.route ? "declared" : "selected" }),
      ...(launch.pane === undefined ? {} : { pane: true }),
      restored,
    })
    // a declared endpoint is probed from the launch on, revival included
    if (launch.route !== undefined && "url" in launch.route) this.#registry.declare(process, launch.route)
    if (restored) this.#enqueue(process, state, { kind: "revived" })
    void session.drive().finally(() => {
      state.ended = true
      this.#log?.info("session_ended", { process, announced: state.announced })
      // death disconnects: the registry forgets, a dead address never
      // shows again, and a pane's relay severs both wires
      this.#registry.forget(process)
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
    this.#registry.forget(process)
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
    const deadline = Date.now() + this.wall(timeoutMs)
    // THE ROUTED WAIT RUNS TO THE ROUTE'S STANDING: readiness is what the
    // caller of a routed spawn awaits, so its wait admits the route's
    // evidence, passes a stream frame that published nothing (a banner
    // before the bind) as observed prefix, and, once a frame published the
    // route, runs through the probe's answer within the same wall — the
    // receipt carries the evidence, and the event never arrives again as an
    // input (a receipt that promised "an event follows" sent a live model
    // to probe the upstream itself one cycle before the evidence landed)
    const routed = state.launch.route !== undefined
    const evidence = (delivery: Delivery): boolean => delivery.kind === "route" || isTerminal(delivery)
    let accepts = ComputerSessions.#accepts(waitFor, routed)
    const content: Content[number][] = []
    let last: Delivery | undefined
    const started = Date.now()
    this.#log?.info("session_wait", { process, waitFor, wallMs: deadline - started, routed })
    const settled = (outcome: "event" | "timeout" | "aborted"): void => this.#log?.info("session_wait_settled", {
      process,
      outcome,
      ...(last === undefined ? {} : { observed: last.kind }),
      carried: content.length,
      ...(routed ? { published: this.#registry.route(process) !== undefined } : {}),
      ms: Date.now() - started,
    })
    for (;;) {
      const verdict = await this.#waitForPending(state, accepts, Math.max(0, deadline - Date.now()), signal)
      if (verdict === "aborted") {
        settled("aborted")
        throw new DOMException("spawn interrupted", "AbortError")
      }
      // A quiet wall is an outcome, never the session's death — the same law
      // the awaited stdin settles by: the session stands and its later output
      // follows the launch's observation policy (a live model read the killed
      // spawn as "shells are unavailable" and gave up the task).
      if (verdict === "timeout") {
        settled("timeout")
        return { content, selected: false, ended: false, outcome: "timeout" }
      }
      const through = state.pending.findIndex(accepts)
      if (through < 0) throw new Error("process ended without the requested observable event")
      last = state.pending[through]
      if (last === undefined) throw new Error("process observation disappeared")
      content.push(...state.pending.splice(0, through + 1).flatMap((delivery) => this.#notice(process, state, state.sequence++, delivery)))
      if (!routed || last.kind === "route" || isTerminal(last)) break
      if (this.#registry.route(process) !== undefined) accepts = evidence
    }
    settled("event")
    return {
      content,
      selected: waitFor === "event" || last.kind === waitFor || last.kind === "route",
      ended: isTerminal(last),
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
    const awaitedAt = Date.now()
    this.#log?.info("stdin_awaited", { process, waitFor, bytes: bytes.length, pull, wallMs: timeout })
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
    this.#log?.info("stdin_settled", { process, outcome: verdict, ...(capture.observed === undefined ? {} : { observed: capture.observed.kind }), held: capture.carried, ms: Date.now() - awaitedAt })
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
    this.#log?.info("session_stopped", { process, terminal })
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
    return [...this.#sessions.entries()].filter(([, state]) => state.announced).map(([process, state]) => ({ process, launch: describeLaunch(state.launch) }))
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
    this.#registry.shutdown()
    await Promise.all([...this.#sessions.values()].map((state) => state.session.stop(this.#grace, { suspending: true }).catch(() => "lost")))
    await Promise.all([...this.#sessions.values()].map((state) => state.chain.catch(() => undefined)))
    this.#lifetime.abort()
  }

  async run(launch: SessionLaunch, options: Readonly<{ input?: string; timeoutMs?: number; signal?: AbortSignal }>): Promise<SessionResult> {
    const timeout = Math.min(options.timeoutMs ?? this.#defaultTimeout, this.#maxTimeout)
    const lifetime = new AbortController()
    const runStarted = Date.now()
    const external = await this.#computer.spawn(externalLaunch(launch), lifetime.signal)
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
        this.#log?.warn("run_wall", { kind: launch.kind, ...(launch.kind === "program" ? { program: launch.program.value } : { command: launch.command }), timeoutMs: timeout, verdict, stdout: stdout.reduce((n, c) => n + c.length, 0), stderr: stderr.reduce((n, c) => n + c.length, 0) })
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
      this.#log?.trace("run_ended", { kind: launch.kind, ...(launch.kind === "program" ? { program: launch.program.value } : { command: launch.command }), exitCode: exit.code, signal: exit.signal, stdout: size, ms: Date.now() - runStarted })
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
          const launch = restoreLaunch(this.#memory, value["launch"], block)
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
    const revived = [...launches.keys()].filter((process) => !dead.has(process))
    this.#log?.info("sessions_restored", { revived, dead: dead.size })
    for (const process of revived) {
      const launch = launches.get(process)
      if (launch === undefined) continue
      void this.open(process, launch, true, sequences.get(process) ?? 0).catch((error: unknown) => this.#log?.warn("session_revival_failed", { process, hint: error instanceof Error ? error.message : String(error) }))
    }
  }

  async #receive(process: string, state: SessionState, delivery: Delivery): Promise<void> {
    this.#log?.trace("session_event", { process, kind: delivery.kind, ...("bytes" in delivery ? { bytes: delivery.bytes.length } : {}), ...(delivery.kind === "exit" ? { code: delivery.code, signal: delivery.signal } : {}), pending: !state.announced })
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
      this.#log?.trace("session_held", { process, kind: delivery.kind, heldBytes: state.heldBytes, dropped: state.dropped.bytes })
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
    this.#log?.trace("session_admitted", { process, kind: delivery.kind, sequence: state.sequence - 1, wake, prefix: prefix.length > 0 })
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

  /** The route control lines a suppressed stdout frame carried, numbered
   * as one event; nothing when the bytes had no machine-visible effect. */
  #routeNotice(process: string, state: SessionState, bytes: Uint8Array): Content | undefined {
    const controls = this.#registry.controls(process, state.launch.route, bytes)
    if (controls === undefined) return undefined
    const sequence = state.sequence++
    return [
      { kind: "json", value: { process, sequence, event: "stdout", bytes: bytes.length } },
      { kind: "text", text: `${controls.join("\n")}\n` },
    ]
  }

  /** Resolve one private upstream by its owning process. */
  route(process: string): LiveRoute | undefined {
    return this.#registry.route(process)
  }

  /** THE CONCEALMENT over every observation — the registry's law, reachable here. */
  conceal(text: string): string {
    return this.#registry.conceal(text)
  }

  views(): readonly LiveView[] {
    return this.#registry.views()
  }

  paneByToken(token: string): PaneSession | undefined {
    return this.#registry.paneByToken(token)
  }

  paneByProcess(process: string): PaneSession | undefined {
    return this.#registry.paneByProcess(process)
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
      const shown = presentable(delivery.upstream)
      // THE PRESENTABLE ANSWER decides the words: a titled route's tab rises
      // on 2xx or 3xx alone; any other answer names the standing it lacks
      const standing = delivery.title === undefined
        ? "the route proxies it; an API-only route owes no tab"
        : shown
          ? "the glass raises its live tab: the operator sees this page now, and no surface declaration, browser, fetch, screenshot or further act presents it better"
          : "not a presentable page, so the glass raises no tab yet; the machine keeps probing, and the tab rises on the first 2xx or 3xx answer"
      return [
        { kind: "json", value: { process, sequence, event: "route", door, ...(delivery.title === undefined ? {} : { title: delivery.title, view: shown ? "raised" : "waiting" }), upstream: delivery.upstream } },
        { kind: "text", text: `[live route${delivery.title === undefined ? "" : ` "${delivery.title}"`} at ${door} — ${evidenceText(delivery.upstream)}; ${standing}]\n` },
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
    if (text !== undefined) text = this.#registry.observe(process, state.launch.route, delivery.kind, text)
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

  /** The accepted-event class of one awaited observation: the selected
   * stream kind, or any terminal — a terminal always settles the wait — and,
   * for a routed spawn's own wait, the route's standing. A pane's attach
   * settles nothing. */
  static #accepts(waitFor: SessionWait, routed = false): (delivery: Delivery) => boolean {
    return (delivery) => {
      if (delivery.kind === "pane") return false
      if (delivery.kind === "route") return routed
      return waitFor === "event" || delivery.kind === waitFor || isTerminal(delivery)
    }
  }

}
