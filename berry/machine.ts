import { errorMessage } from "./utils/errors.cjs"
import { observeSafely } from "./utils/observation.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "./utils/json.ts"
import { Address } from "./memory/address.ts"
import type { Block } from "./memory/block.ts"
import { exportBundle, importBundle, type Bundle } from "./memory/bundle.ts"
import type { Memory } from "./memory/memory.ts"
import { closure } from "./memory/graph.ts"
import type { Context, Model } from "./model.ts"
import { REASONING_WALL_REASON, contextInstructions } from "./model.ts"
import { Processor, type ExecutionTrace, type InputContent, type ProcessorOptions, type ProcessorStatus, type ProcessorTrace } from "./processor/processor.ts"
import { line, type Registers } from "./processor/registers.ts"
import { compaction, windowFill, type Pressure, type WindowPolicy } from "./processor/compaction.ts"
import { encodeValue, type Tool } from "./processor/invocation.ts"
import { invocationAt, readEvent, requestId } from "./processor/record.ts"
import { readContextDescriptor } from "./processor/context-descriptor.ts"
import { contextBytes, mediaBytes } from "./processor/context-size.ts"

export interface HeadStorage {
  read(): Address | undefined
  compareExchange(expected: Address | undefined, replacement: Address): boolean
}

/** Model selection is Machine scheduling state, judged fresh from the record at the registers' head; it is never embedded in a Block. */
export type ModelSelection = (target: Address, registers: Registers) => Model

/** The numeric face: a value's numbers, booleans and nulls are diagnostics; its words are payload and stay in the record. */
export type Facts = Readonly<Record<string, number | boolean | null>>

export type MachineTrace =
  | Readonly<{ kind: "machine.start"; head: string; restored: boolean }>
  | Readonly<{ kind: "machine.head"; before?: string; after: string; transition: "origin" | "input" | "observation" | "step" | "selection" | "result" | "base" }>
  | Readonly<{ kind: "machine.compaction"; head: string; base: string; result: string; beforeBytes: number; afterBytes: number }>
  | Readonly<{ kind: "machine.compaction.start"; head: string; request: string; pressure: Pressure }>
  | Readonly<{ kind: "machine.model"; head: string; target: string; tag: string; frame?: string; request: string; turn: number; step: number; frameSteps: number; elapsedMs?: number; remainingMs?: number }>
  | Readonly<{ kind: "machine.model.end"; head: string; step: number; finishReason: string; items: number }>
  /** The window's anatomy before a generation: its bytes by kind, the pictures riding whole, and how many leading
   * messages stand unchanged since the last window, so a cache loss has a named cause (a scrolled picture, a
   * compaction, a wall's chain stepping back) and the stubs' and the compactor's policies have their numbers. */
  | Readonly<{ kind: "machine.window"; step: number; messages: number; stable: number; bytes: Readonly<Record<string, number>>; pictures: readonly string[] }>
  /** A cycle's seconds by owner: the model's, the tools' and the machine's own between the generation's end and the
   * next admission, so the harness's share of the pace is a number and not a remainder. */
  | Readonly<{ kind: "machine.cycle"; step: number; modelMs: number; toolsMs: number; doorMs: number; overheadMs: number }>
  | Readonly<{ kind: "machine.model.failed"; head: string; step: number; cancelled: boolean }>
  | Readonly<{ kind: "machine.state.begin"; head: string }>
  | Readonly<{ kind: "machine.state.end"; head: string; status: ProcessorStatus; history: number; children: number; tools: number }>
  | Readonly<{ kind: "machine.tool.begin"; request: string; slot: number; tool: string; argument: string; argumentBytes: number; facts: Facts }>
  | Readonly<{ kind: "machine.tool.end"; request: string; slot: number; outcome: "success" | "failure" | "cancelled"; value?: string; valueBytes?: number; facts?: Facts }>
  | Readonly<{ kind: "machine.wait"; head: string; active: number }>
  | Readonly<{ kind: "machine.wake"; head: string; active: number }>
  | Readonly<{ kind: "machine.invocation.failure"; request: string; slot: number; reason: string }>
  | Readonly<{ kind: "machine.run.begin"; head: string; maxSteps: number }>
  | Readonly<{ kind: "machine.run.end"; head: string; steps: number }>
  | Readonly<{ kind: "machine.run.cancelled"; head: string; steps: number }>
  | Readonly<{ kind: "machine.fault"; head?: string; reason: string }>
  | Readonly<{ kind: "machine.exhausted"; head: string }>

export type MachineObserver = (event: MachineTrace | ProcessorTrace) => void

export type MachineOptions = Readonly<{
  memory: Memory
  heads: HeadStorage
  model: ModelSelection
  resultBytes: number
  inspection?: ProcessorOptions["inspection"]
  /** The pictures scroll: bytes of pictures a window shows, newest first; the composition ties it to the byte bound. */
  mediaBytes?: number
  tools?: readonly Tool[]
  observe?: MachineObserver
  yield?: (signal?: AbortSignal) => Promise<void>
  frameSteps?: number
  clock?: () => number
  /** One clock: the deadline is an instant on the machine's clock, not a span from each run's start, so every run
   * opened under it observes the same remaining wall clock the operator quotes; the observation counts it down. */
  deadlineAt?: number
  /** The clock's zero reserves the return: within this many milliseconds of the deadline the next generation is the
   * last admitted, compiled without tools so its words are the return; at zero no generation is admitted. */
  returnReserveMs?: number
  /** The observation names what lives: what the composition holds alive outside the record (attached processes),
   * sampled into the observation before each generation. */
  live?: () => readonly Json[]
  /** Portable working-window bound. An inherited frame also reserves one frozen
   * source window; automatic compaction starts at half the working bound. */
  contextBytes?: number
  /** The window is the model's: the selected model's context length in its own tokens, when the catalog names it;
   * with it, the fill is the provider's own count of the last generation, and compaction starts at contextPressure
   * (default 0.75) of the length. Without it, the projection's bytes stand in, at half of contextBytes. */
  contextTokens?: () => number | undefined
  contextPressure?: number
  /** Select an ordinary routine from the already imported root closure. */
  compaction?: (root: Address) => Address | undefined
}>

export type RunResult = Readonly<{ head: Address; steps: number }>

/** The run's budget is spent, the clock's zero or the step cap: it unwinds every frame without joining any, and the
 * run returns what stands at its head, never a fault (schemelike-metacircular-eval 2026-09-09: the cap threw with
 * 3 min 57 s left and the run was scored as infrastructure). */
class Exhausted extends Error {
  constructor() { super("the run's budget is spent") }
}

type RunBudget = { start: Address; steps: number; maxSteps: number; started?: number }

type Settlement =
  | Readonly<{ ok: true; kind: "child"; head: Address }>
  | Readonly<{ ok: true; kind: "tool"; request: Address; slot: number; value: Address }>
  | Readonly<{ ok: false; request: Address; slot: number; error: unknown }>


const FACTS_LIMIT = 24

/** The numeric face of a JSON value in Memory: its top-level numbers, booleans and nulls, bounded; no words. */
const face = (memory: Memory, address: Address): Readonly<{ bytes: number; facts: Facts }> => {
  const block = memory.get(address)
  if (block === undefined) return { bytes: 0, facts: {} }
  const bytes = block.data().length
  try {
    const held = decodeJson(block.data())
    if (!isJsonObject(held)) return { bytes, facts: {} }
    return { bytes, facts: Object.fromEntries(Object.entries(held).filter(([, value]) => typeof value === "number" || typeof value === "boolean" || value === null).slice(0, FACTS_LIMIT)) as Facts }
  } catch {
    return { bytes, facts: {} }
  }
}

class InvocationFailure extends Error {
  constructor(error: unknown) {
    super(errorMessage(error), { cause: error })
  }
}

type Transition = Extract<MachineTrace, { kind: "machine.head" }>["transition"]
type Publish = (head: Address, transition: Transition) => void
type ExecutionLine = Readonly<{ head: () => Address; publish: Publish }>

/** Owns the selected head and schedules Processor frames to completion. */
/** The window's anatomy: bytes by the kind of message that carries them, the pictures riding whole, and a digest per
 * message for the prefix that stands from one window to the next. */
const windowAnatomy = (context: Context): Readonly<{ bytes: Readonly<Record<string, number>>; pictures: readonly string[]; digests: readonly string[] }> => {
  const bytes: Record<string, number> = { system: Buffer.byteLength(contextInstructions(context)), inputs: 0, words: 0, calls: 0, receipts: 0, rejections: 0, observation: 0, pictures: 0 }
  const pictures: string[] = []
  const digests: string[] = []
  for (const message of context.messages) {
    let text = 0
    for (const part of message.content) {
      if (part.kind === "text") text += Buffer.byteLength(part.text)
      else if (/^(image|video|audio)\//.test(part.mediaType)) { bytes["pictures"] = (bytes["pictures"] ?? 0) + part.data.length; pictures.push(part.address) }
      else text += part.data.length
    }
    const kind = message.role === "assistant" ? "words" : message.role === "tool" ? "receipts"
      : "source" in message ? ("observation" in message && message.observation === true ? "observation" : "rejection" in message && message.rejection === true ? "rejections" : "receipts") : "inputs"
    bytes[kind] = (bytes[kind] ?? 0) + text
    if (message.role === "assistant" && message.calls !== undefined) { const calls = Buffer.byteLength(JSON.stringify(message.calls)); bytes["calls"] = (bytes["calls"] ?? 0) + calls }
    digests.push(Address.hash(new TextEncoder().encode(JSON.stringify({ role: message.role, ...("source" in message ? { source: message.source } : {}), content: message.content.map((part) => part.kind === "text" ? part.text : `${part.mediaType}:${part.address}`), ...(message.role === "assistant" && message.calls !== undefined ? { calls: message.calls } : {}) }))).toString())
  }
  return { bytes, pictures, digests }
}

export class Machine {
  readonly #memory: Memory
  readonly #heads: HeadStorage
  readonly #model: ModelSelection
  readonly #observe: MachineObserver | undefined
  readonly #yield: MachineOptions["yield"]
  readonly #frameSteps: number | undefined
  readonly #clock: MachineOptions["clock"]
  readonly #processor: Processor
  readonly #listeners = new Set<(head: Address) => void>()
  #head: Address | undefined
  #driving = false
  #inputWake: (() => void) | undefined
  readonly #deadlineAt: number | undefined
  readonly #returnReserveMs: number
  /** the reserve is measured: the duration of every generation this machine has run, on its own clock. */
  /** The pace: the round trip from one admission to the next, the model's time with its tools and the machine's own,
   * so a forecast of how many more fit counts what a generation costs the clock (circuit-fibsqrt 2026-09-09: "about
   * 21 more fit" from model seconds alone, then two 120 s generator runs). */
  readonly #paceMs: number[] = []
  #lastAdmissionMs: number | undefined
  /** The generations that ended at the reasoning wall and the hidden time they cost: the gauge names them, so the
   * model reads its own spiral in the pace and not only in each rejection. */
  readonly #walls = { count: 0, ms: 0 }
  /** the reserve is the return's cost: the model time of this machine's productive generations, whose median with the
   * constant reserves the last, tool-less one; a round trip with its tools and waits is the pace, not the return
   * (count-dataset-tokens 2026-09-10: two 300 s waits the model chose moved the reserve 21 to 230 s and back). */
  readonly #returnMs: number[] = []
  /** The last window's message digests, for the prefix that stands from one window to the next. */
  #lastWindow: readonly string[] = []
  /** The cycle in flight on the process clock, the machine's own clock untouched: the generation's admission and end,
   * and the tools' span. */
  #cycle: { step: number; admittedAt?: number; endedAt?: number; toolsBegan?: number; toolsEnded?: number } = { step: 0 }
  /** Whether the last generation ended at the reasoning wall: its cycle is the wall's cost, named apart, never the pace
   * the reserve and the forecast fold over (feal 2026-09-09: a median folded over eight walled generations of eleven grew
   * the reserve to 2 min 24 s and cut the run with 173 s unused). */
  #lastRejected = false
  readonly #live: MachineOptions["live"]
  readonly #contextBytes: number
  readonly #compaction: MachineOptions["compaction"]
  readonly #contextTokens: MachineOptions["contextTokens"]
  readonly #contextPressure: number
  #compactionTarget: Address | undefined

  constructor(options: MachineOptions) {
    this.#contextBytes = options.contextBytes ?? 256 * 1024
    if (!Number.isSafeInteger(this.#contextBytes) || this.#contextBytes < 1 || this.#contextBytes > Math.floor(Number.MAX_SAFE_INTEGER / 2)) throw new Error("contextBytes must be a positive integer with room for one inherited reserve")
    this.#compaction = options.compaction
    this.#contextTokens = options.contextTokens
    this.#contextPressure = options.contextPressure ?? 0.75
    if (!(this.#contextPressure > 0 && this.#contextPressure <= 1)) throw new Error("contextPressure must lie in (0, 1]")
    if (options.frameSteps !== undefined && (!Number.isSafeInteger(options.frameSteps) || options.frameSteps < 1)) throw new Error("frameSteps must be a positive integer")
    if (options.deadlineAt !== undefined && !Number.isFinite(options.deadlineAt)) throw new Error("deadlineAt must be a finite instant")
    this.#deadlineAt = options.deadlineAt
    this.#returnReserveMs = options.returnReserveMs ?? 15_000
    if (!Number.isSafeInteger(this.#returnReserveMs) || this.#returnReserveMs < 0) throw new Error("returnReserveMs must be a non-negative integer")
    this.#live = options.live
    this.#memory = options.memory
    this.#heads = options.heads
    this.#model = options.model
    this.#observe = observeSafely(options.observe)
    this.#yield = options.yield
    this.#frameSteps = options.frameSteps
    this.#clock = options.clock
    this.#processor = new Processor(options.memory, { resultBytes: options.resultBytes, ...(options.inspection === undefined ? {} : { inspection: options.inspection }), ...(options.mediaBytes === undefined ? {} : { mediaBytes: options.mediaBytes }), ...(options.tools === undefined ? {} : { tools: options.tools }), ...(options.observe === undefined ? {} : { observe: options.observe }) })
  }

  start(): Registers
  start(bundle: Bundle, argument: Address): Registers
  start(bundle?: Bundle, argument?: Address): Registers {
    if (this.#head !== undefined) throw new Error("machine is already started")
    const standing = this.#heads.read()
    let restored = false
    if (standing !== undefined) {
      if (bundle !== undefined || argument !== undefined) throw new Error("restored start takes neither Bundle nor argument")
      const origin = readEvent(this.#memory, this.#processor.registers(standing).tag)
      if (origin.kind !== "origin") throw new Error("machine tag is not an origin")
      this.#selectCompaction(origin.target)
      this.#head = standing
      restored = true
    } else {
      if (bundle === undefined || argument === undefined) throw new Error("fresh start requires a Bundle and argument Address")
      const target = importBundle(this.#memory, bundle)
      this.#selectCompaction(target)
      const head = this.#processor.origin(target, argument)
      this.#commit(head, "origin")
    }
    this.#observe?.({ kind: "machine.start", head: this.head.toString(), restored })
    return this.registers
  }

  stop(): void {
    if (this.#driving) throw new Error("cannot stop a running machine")
    this.#head = undefined
  }

  get head(): Address {
    const head = this.#head
    if (head === undefined) throw new Error("machine is not started")
    return head
  }

  get registers(): Registers {
    return this.#processor.registers(this.head)
  }

  get status(): ProcessorStatus {
    return this.#processor.status(this.head)
  }

  trace(): ExecutionTrace {
    return this.#processor.trace(this.head)
  }

  compile(): Context {
    return this.#processor.compile(this.head)
  }

  input(content: InputContent): Address {
    const head = this.#processor.input(this.head, content)
    this.#commit(head, "input")
    this.#inputWake?.()
    return head
  }

  read(address: Address): Block | undefined {
    return this.#memory.get(address)
  }

  export(): Bundle {
    return exportBundle(this.#memory, this.head)
  }

  subscribe(listener: (head: Address) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async run(maxSteps: number, signal?: AbortSignal): Promise<RunResult> {
    if (this.#driving) throw new Error("machine is already running")
    if (!Number.isSafeInteger(maxSteps) || maxSteps <= 0) throw new Error("maxSteps must be a positive integer")
    const initial = this.head
    const started = this.#time()
    const budget: RunBudget = { start: initial, steps: 0, maxSteps, ...(started === undefined ? {} : { started }) }
    this.#driving = true
    this.#observe?.({ kind: "machine.run.begin", head: this.head.toString(), maxSteps })
    try {
      const head = await this.#drive({ head: () => this.head, publish: (advanced, transition) => this.#commit(advanced, transition) }, budget, signal, true)
      this.#observe?.({ kind: "machine.run.end", head: head.toString(), steps: budget.steps })
      return Object.freeze({ head, steps: budget.steps })
    } catch (error) {
      if (error instanceof Exhausted) {
        this.#observe?.({ kind: "machine.run.end", head: this.head.toString(), steps: budget.steps })
        return Object.freeze({ head: this.head, steps: budget.steps })
      }
      if (signal?.aborted === true) this.#observe?.({ kind: "machine.run.cancelled", head: this.head.toString(), steps: budget.steps })
      else this.#observe?.({ kind: "machine.fault", ...(this.#head === undefined ? {} : { head: this.#head.toString() }), reason: errorMessage(error) })
      throw error
    } finally {
      this.#driving = false
    }
  }

  async #drive(scope: ExecutionLine, budget: RunBudget, signal?: AbortSignal, root = false): Promise<Address> {
    let frameSteps = 0
    let lastWordAsked = false
    const controller = new AbortController()
    const cancellation = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    const active = new Map<string, Promise<void>>()
    let receive: (() => void) | undefined
    const wake = (): void => { const resolve = receive; receive = undefined; resolve?.() }
    const wait = async (): Promise<void> => {
      if (active.size === 0) throw new Error("process is waiting without an open frame")
      const parked = scope.head().toString()
      this.#observe?.({ kind: "machine.wait", head: parked, active: active.size })
      await new Promise<void>(resolve => { receive = resolve })
      this.#observe?.({ kind: "machine.wake", head: parked, active: active.size })
    }
    if (root) this.#inputWake = wake
    cancellation.addEventListener("abort", wake)
    const settle = (settled: Settlement): void => {
      if (!settled.ok) {
        if (cancellation.aborted) return
        if (!(settled.error instanceof InvocationFailure)) throw settled.error
        this.#observe?.({ kind: "machine.invocation.failure", request: settled.request.toString(), slot: settled.slot, reason: errorMessage(settled.error) })
        // A refusal that names a repair carries the literal repair: the standing references its words spell are its edges.
        const spelled = encodeValue({ error: errorMessage(settled.error) }, "failure")
        const value = spelled instanceof Address ? spelled : this.#memory.append(spelled.data(), spelled.edges.filter((edge) => this.#memory.get(edge) !== undefined))
        scope.publish(this.#processor.result(scope.head(), settled.request, settled.slot, value), "result")
      } else if (settled.kind === "child") {
        scope.publish(this.#processor.join(scope.head(), settled.head), "result")
      } else {
        scope.publish(this.#processor.result(scope.head(), settled.request, settled.slot, settled.value), "result")
      }
    }
    const track = (key: string, running: Promise<Settlement>): void => {
      active.set(key, running.then((settled) => {
        try { settle(settled) } catch (error) { controller.abort(error) }
        finally { active.delete(key); wake() }
      }))
    }
    try {
      const initial = readEvent(this.#memory, scope.head())
      if (initial.kind === "frame" && this.#compactionTarget?.equals(invocationAt(this.#memory, initial.request, initial.slot).tool)) {
        const request = readEvent(this.#memory, initial.request)
        if (request.kind !== "output") throw new Error("frame request is not an output")
        scope.publish(this.#processor.setBase(scope.head(), this.#processor.registers(request.predecessor).base), "base")
      }
      for (;;) {
        cancellation.throwIfAborted()
        if (this.#yield !== undefined) await this.#yield(cancellation)
        this.#observe?.({ kind: "machine.state.begin", head: scope.head().toString() })
        let state = this.#processor.state(scope.head())
        this.#observe?.({ kind: "machine.state.end", head: scope.head().toString(), status: state.status, history: state.historyLength, children: state.children.length, tools: state.tools.length })
        if (state.status === "terminal") return scope.head()
        for (const child of state.children) {
          const { frame, request, slot } = child
          const key = frame.toString()
          if (active.has(key)) continue
          let childHead = child.head
          const running = this.#drive({ head: () => childHead, publish: (advanced) => {
            childHead = advanced
            scope.publish(this.#processor.select(scope.head(), advanced), "selection")
          } }, budget, cancellation).then(
            (head): Settlement => ({ ok: true, kind: "child", head }),
            (error: unknown): Settlement => ({ ok: false, request, slot, error }),
          )
          track(key, running)
        }
        for (const invocation of state.tools) {
          const key = requestId(invocation.request, invocation.slot)
          if (active.has(key)) continue
          if (this.#observe !== undefined) {
            const argument = face(this.#memory, invocation.argument)
            this.#observe({ kind: "machine.tool.begin", request: invocation.request.toString(), slot: invocation.slot, tool: invocation.tool.toString(), argument: invocation.argument.toString(), argumentBytes: argument.bytes, facts: argument.facts })
          }
          // a wait never outlives the run's return: a tool that waits sees the run's remaining wall clock less the
          // return's reserve and bounds its wait by it, so a line released at its wall still leaves the frame its last
          // generation (feal 2026-09-08: a 998 s line ran to the deadline and the machine was exhausted without a return).
          const remainingMs = ((remaining) => remaining === undefined ? undefined : Math.max(0, remaining - this.#reserveMs()))(this.#remainingMs())
          const timed = Object.freeze({ ...invocation, ...(remainingMs === undefined ? {} : { remainingMs }), batch: state.tools.length })
          this.#cycle.toolsBegan ??= performance.now()
          const running = Promise.resolve().then(() => timed.execute(this.#memory, timed, cancellation)).then(
            (value): Settlement => {
              this.#cycle.toolsEnded = performance.now()
              if (this.#observe !== undefined) {
                const receipt = face(this.#memory, value)
                this.#observe({ kind: "machine.tool.end", request: invocation.request.toString(), slot: invocation.slot, outcome: "success", value: value.toString(), valueBytes: receipt.bytes, facts: receipt.facts })
              }
              return { ok: true, kind: "tool", request: invocation.request, slot: invocation.slot, value }
            },
            (error: unknown): Settlement => {
              this.#cycle.toolsEnded = performance.now()
              this.#observe?.({ kind: "machine.tool.end", request: invocation.request.toString(), slot: invocation.slot, outcome: cancellation.aborted ? "cancelled" : "failure" })
              return { ok: false, request: invocation.request, slot: invocation.slot, error: new InvocationFailure(error) }
            },
          )
          track(key, running)
        }
        if (state.status === "ready") {
          // The cycle is measured where it ends: at the next admission's door, before the compactor asks whether
          // one more generation fits, so the pace holds the generation's model time with its tools and the waits.
          const arrived = this.#time()
          if (arrived !== undefined && this.#lastAdmissionMs !== undefined) { if (!this.#lastRejected) this.#paceMs.push(Math.max(0, arrived - this.#lastAdmissionMs)); this.#lastAdmissionMs = undefined }
          if (this.#cycle.endedAt !== undefined && this.#observe !== undefined) {
            const toolsMs = this.#cycle.toolsBegan === undefined || this.#cycle.toolsEnded === undefined ? 0 : Math.max(0, Math.round(this.#cycle.toolsEnded - this.#cycle.toolsBegan))
            const doorMs = Math.max(0, Math.round(performance.now() - this.#cycle.endedAt))
            this.#observe({ kind: "machine.cycle", step: this.#cycle.step, modelMs: Math.max(0, Math.round(this.#cycle.endedAt - (this.#cycle.admittedAt ?? this.#cycle.endedAt))), toolsMs, doorMs, overheadMs: Math.max(0, doorMs - toolsMs) })
            this.#cycle = { step: this.#cycle.step }
          }
          if (this.#compact(scope)) continue
          // Inheritance retains a frozen caller window alongside the frame's
          // own continuation. Reserve one additional window for any such frame,
          // derived from base, through the same bounded admission path.
          const inherited = state.registers.frame !== undefined && !line(this.#memory, state.registers.head, undefined, "computation").some(entry => entry.address.equals(state.registers.base))
          const limitBytes = this.#contextBytes * (inherited ? 2 : 1)
          const compacting = this.#compactionTarget?.equals(state.compiled.target) === true
          const frameLimit = state.registers.frame === undefined ? undefined : compacting ? Math.min(this.#frameSteps ?? 12, 12) : this.#frameSteps
          if (frameLimit !== undefined && frameSteps >= frameLimit) {
            const last = readEvent(this.#memory, state.registers.head)
            throw new InvocationFailure(new Error(`frame ${state.compiled.context.request} (${readContextDescriptor(this.#memory, state.compiled.target).name}) ended at its limit of ${frameLimit} generations in this run without a return: its last generation ${last.kind === "rejection" ? `was rejected (${last.reason})` : "made a call instead of ending with words"}; calling the routine again starts a fresh child`))
          }
          // The step cap ends the run as the clock's zero does: nothing more is admitted and what stands is the head,
          // never a fault with clock to spare (schemelike-metacircular-eval 2026-09-09: the cap threw with 3 min 57 s
          // left and the run was scored as infrastructure); the generation before it is the last, tool-less one.
          if (budget.steps >= budget.maxSteps) { this.#observe?.({ kind: "machine.exhausted", head: state.registers.head.toString() }); throw new Exhausted() }
          const step = budget.steps + 1
          const now = this.#time()
          this.#lastAdmissionMs = now
          this.#cycle = { step, admittedAt: performance.now() }
          const elapsedMilliseconds = now === undefined || budget.started === undefined ? undefined : now - budget.started
          if (elapsedMilliseconds !== undefined && elapsedMilliseconds < 0) throw new Error("machine clock precedes run start")
          const remainingMilliseconds = this.#remainingMs(now)
          // The clock's zero reserves the return: at zero nothing more is admitted; within the reserve, one last
          // generation without tools, so the frame ends with words before the deadline and not after it.
          if (remainingMilliseconds === 0) { this.#observe?.({ kind: "machine.exhausted", head: state.registers.head.toString() }); throw new Exhausted() }
          // the reserve is measured: the return's reserve holds the constant plus one generation at this machine's
          // measured pace, so the last tool-less generation is admitted while a generation still ends before zero.
          const reserveMs = this.#reserveMs()
          const atReserve = remainingMilliseconds !== undefined && remainingMilliseconds <= reserveMs
          const processes = this.#live?.() ?? []
          const value = this.#memory.append(encodeJson({
            run: {
              start: budget.start.toString(),
              modelSteps: { admitted: step, limit: budget.maxSteps, remaining: budget.maxSteps - step, shared: true },
              ...(elapsedMilliseconds === undefined ? {} : { elapsedMilliseconds: Math.round(elapsedMilliseconds) }),
              ...(remainingMilliseconds === undefined ? {} : { wallClock: { remainingMilliseconds, reserveMilliseconds: reserveMs } }),
              ...(this.#paceMs.length === 0 ? {} : { pace: { generations: this.#paceMs.length, medianMs: this.#paceMedianMs(), longestMs: Math.round(Math.max(...this.#paceMs)), ...(this.#walls.count === 0 ? {} : { walls: { count: this.#walls.count, ms: Math.round(this.#walls.ms) } }) } }),
            },
            computation: {
              request: state.compiled.context.request,
              modelSteps: { admitted: frameSteps + 1, ...(frameLimit === undefined ? {} : { limit: frameLimit, remaining: frameLimit - frameSteps - 1 }) },
              // The return cycle: the observation states that this is the frame's last admitted generation; the
              // processor then compiles it without tools, so a frame at its step limit ends with words.
              // Under a deadline the run's step cap is a budget beside the clock and its last step is the tool-less
              // return; without one, the cap is the operator's pause point and the machine resumes from it.
              ...((frameLimit !== undefined && frameSteps + 1 === frameLimit) || atReserve || (step === budget.maxSteps && this.#deadlineAt !== undefined) ? { lastGeneration: true } : {}),
            },
            ...(processes.length === 0 ? {} : { processes }),
            currentGenerationIncluded: true,
            context: { projectionBytes: contextBytes(state.compiled.context), mediaBytes: mediaBytes(state.compiled.context), limitBytes, pressure: this.#contextPressure, observationIncluded: false, ...windowFill(this.#memory, state.registers.head, this.#contextTokens?.()) },
          }), [])
          const observed = this.#processor.observation(scope.head(), value)
          state = this.#processor.state(observed)
          if (state.status !== "ready") throw new Error("observation changed computation readiness")
          const size = contextBytes(state.compiled.context)
          if (size > limitBytes) {
            if (state.children.some(child => this.#compactionTarget?.equals(child.tool))) { await wait(); continue }
            if (this.#compact(scope, true)) continue
            throw new InvocationFailure(new Error(`frame ${state.compiled.context.request} (${readContextDescriptor(this.#memory, state.compiled.target).name}) needs a window of ${size} bytes, over its limit of ${limitBytes}, and no compaction could shrink it, so it ended without a return; give it a smaller argument or split its work, calling the routine again starts a fresh child`))
          }
          budget.steps += 1
          frameSteps += 1
          scope.publish(observed, "observation")
          const { registers, compiled } = state
          const decision = state.registers.head
          if (this.#observe !== undefined) {
            const anatomy = windowAnatomy(compiled.context)
            const stable = anatomy.digests.findIndex((digest, at) => this.#lastWindow[at] !== digest)
            this.#lastWindow = anatomy.digests
            this.#observe({ kind: "machine.window", step, messages: anatomy.digests.length, stable: stable < 0 ? anatomy.digests.length : stable, bytes: anatomy.bytes, pictures: anatomy.pictures })
          }
          this.#observe?.({ kind: "machine.model", head: decision.toString(), target: compiled.target.toString(), tag: registers.tag.toString(), ...(registers.frame === undefined ? {} : { frame: registers.frame.toString() }), request: compiled.context.request, turn: compiled.context.messages.length, step, frameSteps, ...(elapsedMilliseconds === undefined ? {} : { elapsedMs: Math.round(elapsedMilliseconds) }), ...(remainingMilliseconds === undefined ? {} : { remainingMs: remainingMilliseconds }) })
          const generation = await Promise.resolve().then(() => {
            cancellation.throwIfAborted()
            return this.#model(compiled.target, registers).generate(compiled.context, cancellation)
          }).catch((error: unknown) => {
            this.#observe?.({ kind: "machine.model.failed", head: decision.toString(), step, cancelled: cancellation.aborted })
            cancellation.throwIfAborted()
            // A child's failure is a result its parent reads, so it names the road; the root's failure is the run's own.
            throw new InvocationFailure(registers.frame === undefined ? error : new Error(`the child's model call failed: ${errorMessage(error)}; calling the routine again starts a fresh child`, { cause: error }))
          })
          const ended = this.#time()
          this.#cycle = { step, ...(this.#cycle.admittedAt === undefined ? {} : { admittedAt: this.#cycle.admittedAt }), endedAt: performance.now() }
          const walled = generation.finishReason === "limit" && generation.limit === REASONING_WALL_REASON
          if (walled) { this.#walls.count += 1; this.#walls.ms += now === undefined || ended === undefined ? 0 : Math.max(0, ended - now) }
          this.#observe?.({ kind: "machine.model.end", head: decision.toString(), step, finishReason: generation.finishReason, items: generation.items.length, ...(now === undefined || ended === undefined ? {} : { ms: Math.round(ended - now) }) })
          if (this.#yield !== undefined) await this.#yield(cancellation)
          cancellation.throwIfAborted()
          const stepped = this.#processor.step(state, generation, scope.head())
          // A rejected generation is not a cycle of the pace, a wall's or any other's (count-dataset-tokens 2026-09-10:
          // a 4 s rejected generation in the fold lowered the reserve by 90 s and reopened a gate that had said last).
          this.#lastRejected = readEvent(this.#memory, stepped).kind === "rejection"
          // A productive generation's model time is a sample of the return's cost; a rejected one, walled or not, is no
          // sample, so the reserve a gate was read against does not move while the gate is shut.
          if (!this.#lastRejected && generation.finishReason !== "limit" && now !== undefined && ended !== undefined) this.#returnMs.push(Math.max(0, ended - now))
          // The last word is asked again, once: a frame at its last admitted generation whose words were refused is
          // asked for its return one more time instead of ending without one; a frame that fails that ask too ends
          // at its limit, so a broken child cannot spin on its caller's budget.
          if (frameLimit !== undefined && frameSteps === frameLimit && !lastWordAsked && readEvent(this.#memory, stepped).kind === "rejection") { lastWordAsked = true; frameSteps -= 1 }
          scope.publish(stepped, "step")
          continue
        }

        await wait()
      }
    } finally {
      if (root) this.#inputWake = undefined
      cancellation.removeEventListener("abort", wake)
      if (active.size > 0) {
        controller.abort(new DOMException("parent process ended", "AbortError"))
        await Promise.all(active.values())
      }
    }
  }

  #commit(head: Address, transition: Transition): void {
    const before = this.#head
    if (!this.#heads.compareExchange(before, head)) throw new Error("selected head changed concurrently")
    this.#head = head
    this.#observe?.({ kind: "machine.head", ...(before === undefined ? {} : { before: before.toString() }), after: head.toString(), transition })
    for (const listener of this.#listeners) {
      try { listener(head) } catch { /* observation cannot change lifecycle */ }
    }
  }

  #selectCompaction(root: Address): void {
    const target = this.#compaction?.(root)
    if (target !== undefined) {
      if (!closure(this.#memory, root).some(block => block.address.equals(target))) throw new Error("compaction descriptor is outside the imported root closure")
      readContextDescriptor(this.#memory, target)
    }
    this.#compactionTarget = target
  }

  /** Compaction is decided by processor/compaction.ts over the record and executed here: the base write or the
   * compactor's launch. There is no second pending-summary registry: restart derives the same decision from the line. */
  #compact(scope: ExecutionLine, atWall = false): boolean {
    const target = this.#compactionTarget
    if (target === undefined) return false
    const state = this.#processor.state(scope.head())
    if (state.status !== "ready") return false
    // The compactor is admitted under the clock: only while the remaining wall clock covers the return's reserve
    // and one more generation at the measured pace can its summary land before the deadline.
    const remaining = this.#remainingMs()
    const covered = remaining === undefined || remaining > this.#reserveMs() + this.#paceMedianMs()
    const decision = compaction(this.#memory, this.#processor, state, target, this.#windowPolicy(), { atWall, covered })
    if (decision.kind === "adopt") {
      scope.publish(decision.next, "base")
      this.#observe?.({ kind: "machine.compaction", head: decision.next.toString(), base: decision.base.toString(), result: decision.result.toString(), beforeBytes: decision.beforeBytes, afterBytes: decision.afterBytes })
      return true
    }
    if (decision.kind === "start") {
      scope.publish(decision.request, "step")
      this.#observe?.({ kind: "machine.compaction.start", head: decision.request.toString(), request: decision.request.toString(), pressure: decision.pressure })
      return true
    }
    return false
  }

  #windowPolicy(): WindowPolicy {
    const contextTokens = this.#contextTokens?.()
    return { contextBytes: this.#contextBytes, contextPressure: this.#contextPressure, ...(contextTokens === undefined ? {} : { contextTokens }) }
  }

  #time(): number | undefined {
    if (this.#clock === undefined) return undefined
    const time = this.#clock()
    if (!Number.isFinite(time)) throw new Error("machine clock must return finite milliseconds")
    return time
  }

  /** the reserve is measured: the constant plus the median model time of this machine's productive generations. */
  #reserveMs(): number {
    return this.#returnReserveMs + (this.#returnMs.length === 0 ? 0 : Math.round(median(this.#returnMs)))
  }

  /** The pace: the median duration of this machine's generations so far, 0 before the first. */
  #paceMedianMs(): number {
    return this.#paceMs.length === 0 ? 0 : Math.round(median(this.#paceMs))
  }

  /** The run's remaining wall clock at this instant, when the machine runs under a deadline. */
  #remainingMs(now = this.#time()): number | undefined {
    return now === undefined || this.#deadlineAt === undefined ? undefined : Math.max(0, Math.round(this.#deadlineAt - now))
  }
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}
