import { Address } from "./memory/address.ts"
import type { Block } from "./memory/block.ts"
import { exportBundle, importBundle, type Bundle } from "./memory/bundle.ts"
import type { Memory } from "./memory/memory.ts"
import type { Context, Model } from "./processor/model.ts"
import { Processor, type ExecutionTrace, type InputContent, type ProcessorStatus, type ProcessorTrace } from "./processor/processor.ts"
import type { Registers } from "./processor/registers.ts"
import type { Tool } from "./processor/invocation.ts"
import { encodeJson } from "./processor/json.ts"
import { requestId } from "./processor/record.ts"

export interface HeadStorage {
  read(): Address | undefined
  compareExchange(expected: Address | undefined, replacement: Address): boolean
}

export type ModelSelection = (target: Address, registers: Registers) => Model

export type MachineTrace =
  | Readonly<{ kind: "machine.start"; head: string; restored: boolean }>
  | Readonly<{ kind: "machine.head"; before?: string; after: string; transition: "origin" | "input" | "step" | "selection" | "result" }>
  | Readonly<{ kind: "machine.model"; head: string; target: string; tag: string; frame?: string }>
  | Readonly<{ kind: "machine.run.begin"; head: string; maxSteps: number }>
  | Readonly<{ kind: "machine.run.end"; head: string; steps: number }>
  | Readonly<{ kind: "machine.fault"; head?: string; reason: string }>

export type MachineObserver = (event: MachineTrace | ProcessorTrace) => void

export type MachineOptions = Readonly<{
  memory: Memory
  heads: HeadStorage
  model: ModelSelection
  resultBytes: number
  tools?: readonly Tool[]
  observe?: MachineObserver
}>

export type RunResult = Readonly<{ head: Address; steps: number }>

type Settlement =
  | Readonly<{ ok: true; key: string; kind: "child"; head: Address }>
  | Readonly<{ ok: true; key: string; kind: "tool"; request: Address; slot: number; value: Address }>
  | Readonly<{ ok: false; key: string; request: Address; slot: number; error: unknown }>

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

class InvocationFailure extends Error {
  constructor(error: unknown) {
    super(reason(error), { cause: error })
  }
}

type Transition = Extract<MachineTrace, { kind: "machine.head" }>["transition"]
type Publish = (head: Address, transition: Transition) => void

/** Owns the selected head and schedules Processor frames to completion. */
export class Machine {
  readonly #memory: Memory
  readonly #heads: HeadStorage
  readonly #model: ModelSelection
  readonly #observe: MachineObserver | undefined
  readonly #processor: Processor
  readonly #listeners = new Set<(head: Address) => void>()
  #head: Address | undefined
  #driving = false

  constructor(options: MachineOptions) {
    this.#memory = options.memory
    this.#heads = options.heads
    this.#model = options.model
    this.#observe = options.observe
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
      this.#processor.registers(standing)
      this.#head = standing
      restored = true
    } else {
      if (bundle === undefined || argument === undefined) throw new Error("fresh start requires a Bundle and argument Address")
      const target = importBundle(this.#memory, bundle)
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
    if (this.#driving) throw new Error("input cannot overtake a running step")
    const head = this.#processor.input(this.head, content)
    this.#commit(head, "input")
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
    const budget = { steps: 0, maxSteps }
    this.#driving = true
    this.#observe?.({ kind: "machine.run.begin", head: this.head.toString(), maxSteps })
    try {
      const head = await this.#drive(this.head, budget, (advanced, transition) => this.#commit(advanced, transition), signal)
      this.#observe?.({ kind: "machine.run.end", head: head.toString(), steps: budget.steps })
      return Object.freeze({ head, steps: budget.steps })
    } catch (error) {
      this.#observe?.({ kind: "machine.fault", ...(this.#head === undefined ? {} : { head: this.#head.toString() }), reason: reason(error) })
      throw error
    } finally {
      this.#driving = false
    }
  }

  async #drive(initial: Address, budget: { steps: number; maxSteps: number }, publish: Publish, signal?: AbortSignal): Promise<Address> {
    let head = initial
    const controller = new AbortController()
    const abort = (): void => controller.abort(signal?.reason)
    if (signal?.aborted === true) abort()
    else signal?.addEventListener("abort", abort, { once: true })
    const active = new Map<string, Promise<Settlement>>()
    try {
      for (;;) {
        signal?.throwIfAborted()
        const state = this.#processor.state(head)
        if (state.status === "terminal") return head
        if (state.status === "ready") {
          if (budget.steps >= budget.maxSteps) throw new Error(`machine exceeded ${budget.maxSteps} processor steps`)
          const { registers, compiled } = state
          this.#observe?.({ kind: "machine.model", head: head.toString(), target: compiled.target.toString(), tag: registers.tag.toString(), ...(registers.frame === undefined ? {} : { frame: registers.frame.toString() }) })
          budget.steps += 1
          const generation = await Promise.resolve().then(() => this.#model(compiled.target, registers).generate(compiled.context, signal)).catch((error: unknown) => {
            throw new InvocationFailure(error)
          })
          head = this.#processor.step(state, generation)
          publish(head, "step")
          continue
        }

        for (const child of state.children) {
          const { frame, request, slot } = child
          const key = frame.toString()
          if (active.has(key)) continue
          const running = this.#drive(child.head, budget, (advanced) => {
            head = this.#processor.select(head, advanced)
            publish(head, "selection")
          }, controller.signal).then(
            (completed): Settlement => ({ ok: true, key, kind: "child", head: completed }),
            (error: unknown): Settlement => ({ ok: false, key, request, slot, error }),
          )
          active.set(key, running)
        }
        for (const invocation of state.tools) {
          const key = requestId(invocation.request, invocation.slot)
          if (active.has(key)) continue
          const running = Promise.resolve().then(() => invocation.execute(this.#memory, invocation, controller.signal)).then(
            (value): Settlement => ({ ok: true, key, kind: "tool", request: invocation.request, slot: invocation.slot, value }),
            (error: unknown): Settlement => ({ ok: false, key, request: invocation.request, slot: invocation.slot, error: new InvocationFailure(error) }),
          )
          active.set(key, running)
        }

        if (active.size === 0) throw new Error("process is waiting without an open frame")
        const settled = await Promise.race(active.values())
        active.delete(settled.key)
        if (!settled.ok) {
          if (controller.signal.aborted || !(settled.error instanceof InvocationFailure)) {
            controller.abort(settled.error)
            await Promise.all(active.values())
            throw settled.error
          }
          const value = this.#memory.append(encodeJson({ error: reason(settled.error) }), [])
          head = this.#processor.result(head, settled.request, settled.slot, value)
          publish(head, "result")
          continue
        }
        if (settled.kind === "child") {
          head = this.#processor.join(head, settled.head)
          publish(head, "result")
        } else {
          head = this.#processor.result(head, settled.request, settled.slot, settled.value)
          publish(head, "result")
        }
      }
    } finally {
      signal?.removeEventListener("abort", abort)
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
}
