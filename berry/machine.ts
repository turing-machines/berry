import { errorMessage } from "./utils/errors.cjs"
import { observeSafely } from "./utils/observation.ts"
import { decodeJson, encodeJson, isJsonObject } from "./utils/json.ts"
import { Address } from "./memory/address.ts"
import type { Block } from "./memory/block.ts"
import { exportBundle, importBundle, type Bundle } from "./memory/bundle.ts"
import type { Memory } from "./memory/memory.ts"
import { closure } from "./memory/graph.ts"
import type { Context, Model } from "./model.ts"
import { Processor, type ExecutionTrace, type InputContent, type ProcessorStatus, type ProcessorTrace } from "./processor/processor.ts"
import { line, type Registers } from "./processor/registers.ts"
import { appendValue, type Tool } from "./processor/invocation.ts"
import { decodeContent, invocationAt, isInvocation, readEvent, requestId } from "./processor/record.ts"
import { readContextDescriptor } from "./processor/context-descriptor.ts"
import { contextBytes } from "./processor/context-size.ts"

export interface HeadStorage {
  read(): Address | undefined
  compareExchange(expected: Address | undefined, replacement: Address): boolean
}

/** Model selection is Machine scheduling state, judged fresh from the record at the registers' head; it is never embedded in a Block. */
export type ModelSelection = (target: Address, registers: Registers) => Model

/** THE NUMERIC FACE: a value's numbers, booleans and nulls are diagnostics; its words are payload and stay in the record. */
export type Facts = Readonly<Record<string, number | boolean | null>>

export type MachineTrace =
  | Readonly<{ kind: "machine.start"; head: string; restored: boolean }>
  | Readonly<{ kind: "machine.head"; before?: string; after: string; transition: "origin" | "input" | "observation" | "step" | "selection" | "result" | "base" }>
  | Readonly<{ kind: "machine.compaction"; head: string; base: string; result: string; beforeBytes: number; afterBytes: number }>
  | Readonly<{ kind: "machine.model"; head: string; target: string; tag: string; frame?: string; request: string; turn: number; step: number; frameSteps: number; elapsedMs?: number; remainingMs?: number }>
  | Readonly<{ kind: "machine.model.end"; head: string; step: number; finishReason: string; items: number }>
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

export type MachineObserver = (event: MachineTrace | ProcessorTrace) => void

export type MachineOptions = Readonly<{
  memory: Memory
  heads: HeadStorage
  model: ModelSelection
  resultBytes: number
  tools?: readonly Tool[]
  observe?: MachineObserver
  yield?: (signal?: AbortSignal) => Promise<void>
  frameSteps?: number
  clock?: () => number
  /** The wall the run lives under, in clock milliseconds: the observation counts it down beside the steps. */
  deadlineMs?: number
  /** Portable working-window bound. An inherited frame also reserves one frozen
   * source window; automatic compaction starts at half the working bound. */
  contextBytes?: number
  /** Select an ordinary routine from the already imported root closure. */
  compaction?: (root: Address) => Address | undefined
}>

export type RunResult = Readonly<{ head: Address; steps: number }>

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
  readonly #deadlineMs: number | undefined
  readonly #contextBytes: number
  readonly #compaction: MachineOptions["compaction"]
  #compactionTarget: Address | undefined

  constructor(options: MachineOptions) {
    this.#contextBytes = options.contextBytes ?? 256 * 1024
    if (!Number.isSafeInteger(this.#contextBytes) || this.#contextBytes < 1 || this.#contextBytes > Math.floor(Number.MAX_SAFE_INTEGER / 2)) throw new Error("contextBytes must be a positive integer with room for one inherited reserve")
    this.#compaction = options.compaction
    if (options.frameSteps !== undefined && (!Number.isSafeInteger(options.frameSteps) || options.frameSteps < 1)) throw new Error("frameSteps must be a positive integer")
    if (options.deadlineMs !== undefined && (!Number.isFinite(options.deadlineMs) || options.deadlineMs <= 0)) throw new Error("deadlineMs must be positive")
    this.#deadlineMs = options.deadlineMs
    this.#memory = options.memory
    this.#heads = options.heads
    this.#model = options.model
    this.#observe = observeSafely(options.observe)
    this.#yield = options.yield
    this.#frameSteps = options.frameSteps
    this.#clock = options.clock
    this.#processor = new Processor(options.memory, { resultBytes: options.resultBytes, ...(options.tools === undefined ? {} : { tools: options.tools }), ...(options.observe === undefined ? {} : { observe: options.observe }) })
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
      if (signal?.aborted === true) this.#observe?.({ kind: "machine.run.cancelled", head: this.head.toString(), steps: budget.steps })
      else this.#observe?.({ kind: "machine.fault", ...(this.#head === undefined ? {} : { head: this.#head.toString() }), reason: errorMessage(error) })
      throw error
    } finally {
      this.#driving = false
    }
  }

  async #drive(scope: ExecutionLine, budget: RunBudget, signal?: AbortSignal, root = false): Promise<Address> {
    let frameSteps = 0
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
        const value = this.#memory.append(encodeJson({ error: errorMessage(settled.error) }), [])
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
          // A WAIT NEVER OUTLIVES THE RUN: a tool that waits sees the run's remaining wall clock and bounds its wait by it.
          const now = this.#time()
          const remainingMs = now === undefined || budget.started === undefined || this.#deadlineMs === undefined ? undefined : Math.max(0, Math.round(this.#deadlineMs - (now - budget.started)))
          const timed = remainingMs === undefined ? invocation : Object.freeze({ ...invocation, remainingMs })
          const running = Promise.resolve().then(() => timed.execute(this.#memory, timed, cancellation)).then(
            (value): Settlement => {
              if (this.#observe !== undefined) {
                const receipt = face(this.#memory, value)
                this.#observe({ kind: "machine.tool.end", request: invocation.request.toString(), slot: invocation.slot, outcome: "success", value: value.toString(), valueBytes: receipt.bytes, facts: receipt.facts })
              }
              return { ok: true, kind: "tool", request: invocation.request, slot: invocation.slot, value }
            },
            (error: unknown): Settlement => {
              this.#observe?.({ kind: "machine.tool.end", request: invocation.request.toString(), slot: invocation.slot, outcome: cancellation.aborted ? "cancelled" : "failure" })
              return { ok: false, request: invocation.request, slot: invocation.slot, error: new InvocationFailure(error) }
            },
          )
          track(key, running)
        }
        if (state.status === "ready") {
          if (this.#compact(scope)) continue
          // Inheritance retains a frozen caller window alongside the frame's
          // own continuation. Reserve one additional window for any such frame,
          // derived from base, through the same bounded admission path.
          const inherited = state.registers.frame !== undefined && !line(this.#memory, state.registers.head, undefined, "computation").some(entry => entry.address.equals(state.registers.base))
          const limitBytes = this.#contextBytes * (inherited ? 2 : 1)
          const compacting = this.#compactionTarget?.equals(state.compiled.target) === true
          const frameLimit = state.registers.frame === undefined ? undefined : compacting ? Math.min(this.#frameSteps ?? 12, 12) : this.#frameSteps
          if (frameLimit !== undefined && frameSteps >= frameLimit) throw new InvocationFailure(new Error(`frame exceeded ${frameLimit} processor steps`))
          if (budget.steps >= budget.maxSteps) throw new Error(`machine exceeded ${budget.maxSteps} processor steps`)
          const step = budget.steps + 1
          const now = this.#time()
          const elapsedMilliseconds = now === undefined || budget.started === undefined ? undefined : now - budget.started
          if (elapsedMilliseconds !== undefined && elapsedMilliseconds < 0) throw new Error("machine clock precedes run start")
          const value = this.#memory.append(encodeJson({
            run: {
              start: budget.start.toString(),
              modelSteps: { admitted: step, limit: budget.maxSteps, remaining: budget.maxSteps - step, shared: true },
              ...(elapsedMilliseconds === undefined ? {} : { elapsedMilliseconds }),
              ...(elapsedMilliseconds === undefined || this.#deadlineMs === undefined ? {} : { wallClock: { limitMilliseconds: this.#deadlineMs, remainingMilliseconds: Math.max(0, Math.round(this.#deadlineMs - elapsedMilliseconds)) } }),
            },
            computation: {
              request: state.compiled.context.request,
              modelSteps: { admitted: frameSteps + 1, ...(frameLimit === undefined ? {} : { limit: frameLimit, remaining: frameLimit - frameSteps - 1 }) },
            },
            currentGenerationIncluded: true,
            context: { projectionBytes: contextBytes(state.compiled.context), limitBytes, observationIncluded: false },
          }), [])
          const observed = this.#processor.observation(scope.head(), value)
          state = this.#processor.state(observed)
          if (state.status !== "ready") throw new Error("observation changed computation readiness")
          const size = contextBytes(state.compiled.context)
          if (size > limitBytes) {
            if (state.children.some(child => this.#compactionTarget?.equals(child.tool))) { await wait(); continue }
            if (this.#compact(scope, true)) continue
            throw new InvocationFailure(new Error(`context projection requires ${size} bytes, exceeding ${limitBytes}`))
          }
          budget.steps += 1
          frameSteps += 1
          scope.publish(observed, "observation")
          const { registers, compiled } = state
          const decision = state.registers.head
          this.#observe?.({ kind: "machine.model", head: decision.toString(), target: compiled.target.toString(), tag: registers.tag.toString(), ...(registers.frame === undefined ? {} : { frame: registers.frame.toString() }), request: compiled.context.request, turn: compiled.context.messages.length, step, frameSteps, ...(elapsedMilliseconds === undefined ? {} : { elapsedMs: Math.round(elapsedMilliseconds) }), ...(elapsedMilliseconds === undefined || this.#deadlineMs === undefined ? {} : { remainingMs: Math.max(0, Math.round(this.#deadlineMs - elapsedMilliseconds)) }) })
          const generation = await Promise.resolve().then(() => {
            cancellation.throwIfAborted()
            return this.#model(compiled.target, registers).generate(compiled.context, cancellation)
          }).catch((error: unknown) => {
            this.#observe?.({ kind: "machine.model.failed", head: decision.toString(), step, cancelled: cancellation.aborted })
            cancellation.throwIfAborted()
            throw new InvocationFailure(error)
          })
          this.#observe?.({ kind: "machine.model.end", head: decision.toString(), step, finishReason: generation.finishReason, items: generation.items.length })
          if (this.#yield !== undefined) await this.#yield(cancellation)
          cancellation.throwIfAborted()
          scope.publish(this.#processor.step(state, generation, scope.head()), "step")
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

  /** Policy over ordinary requests, results and base writes. There is no second
   * pending-summary registry: restart derives the same decision from the line. */
  #compact(scope: ExecutionLine, pressure = false): boolean {
    const target = this.#compactionTarget
    if (target === undefined) return false
    const head = scope.head()
    const state = this.#processor.state(head)
    if (state.status !== "ready" || state.compiled.target.equals(target)) return false
    const history = line(this.#memory, head, undefined, "computation")
    const lastBase = history.findLastIndex(({ event }) => event.kind === "base")
    const recent = history.slice(lastBase + 1)
    const beforeBytes = contextBytes(state.compiled.context)
    for (const { event } of recent.toReversed()) {
      if (event.kind !== "result" || !invocationAt(this.#memory, event.request, event.slot).tool.equals(target)) continue
      const request = readEvent(this.#memory, event.request)
      if (request.kind !== "output") throw new Error("result request is not an output")
      const sourceBase = this.#processor.registers(request.predecessor).base
      if (!sourceBase.equals(state.registers.base)) continue
      const selected = history.findLast(({ event: held }) => {
        if (held.kind !== "selection") return false
        const returned = readEvent(this.#memory, held.head)
        if (returned.kind !== "return" || !returned.value.equals(event.value)) return false
        const frame = line(this.#memory, held.head, undefined, "computation")[0]?.event
        return frame?.kind === "frame" && frame.request.equals(event.request) && frame.slot === event.slot
      })?.event
      if (selected?.kind !== "selection" || !this.#processor.registers(selected.head).base.equals(sourceBase)) continue
      const block = this.#memory.get(event.value)!
      try {
        if (!decodeContent(block).some(part => part.kind === "data" || part.text.trim() !== "")) continue
      } catch (error) {
        const failure = decodeJson(block.data())
        if (isJsonObject(failure) && typeof failure.error === "string") continue
        throw error
      }
      // Keep the entire call batch and all subsequent arrivals. The delivered
      // summary stays in its chronological result position, without a wrapper.
      const next = this.#processor.setBase(head, event.request)
      const afterBytes = contextBytes(this.#processor.compile(next))
      const returnedBytes = contextBytes({ system: "", tools: [], messages: state.compiled.context.messages.filter(message => message.role === "user" && "call" in message && message.call === requestId(event.request, event.slot)) })
      if (beforeBytes - afterBytes <= returnedBytes) continue
      scope.publish(next, "base")
      this.#observe?.({ kind: "machine.compaction", head: next.toString(), base: event.request.toString(), result: event.value.toString(), beforeBytes, afterBytes })
      return true
    }
    if (state.children.some(child => child.tool.equals(target))) return false
    // One automatic attempt per unchanged base. A failed or unhelpful result
    // remains ordinary evidence; the scheduler must not start a retry loop.
    if (recent.some(({ event }) => event.kind === "output" && event.items.some(item => isInvocation(item) && item.tool.equals(target)))) return false
    if (lastBase >= 0 && !recent.some(({ event }) => event.kind === "input" || event.kind === "output" || event.kind === "return")) return false
    if (!pressure && beforeBytes <= this.#contextBytes * 0.5) return false
    scope.publish(this.#processor.invoke(head, target, appendValue(this.#memory, {})), "step")
    return true
  }

  #time(): number | undefined {
    if (this.#clock === undefined) return undefined
    const time = this.#clock()
    if (!Number.isFinite(time)) throw new Error("machine clock must return finite milliseconds")
    return time
  }
}
