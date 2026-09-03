import { Address } from "./memory/address.ts"
import type { Block } from "./memory/block.ts"
import { exportBundle, importBundle, type Bundle } from "./memory/bundle.ts"
import type { Memory } from "./memory/memory.ts"
import type { Json } from "./processor/json.ts"
import type { Context, Model } from "./processor/model.ts"
import { Processor, type ProcessorTrace } from "./processor/processor.ts"
import type { Content } from "./processor/record.ts"
import type { Registers } from "./processor/registers.ts"

export interface HeadStorage {
  read(): Address | undefined
  write(head: Address): void
}

export type ModelSelection = (system: Address, registers: Registers) => Model

export type MachineTrace =
  | Readonly<{ kind: "machine.start"; head: string; restored: boolean }>
  | Readonly<{ kind: "machine.head"; before?: string; after: string; transition: "boot" | "input" | "step" | "join" }>
  | Readonly<{ kind: "machine.model"; head: string; system: string; tag: string; frame?: string }>
  | Readonly<{ kind: "machine.run.begin"; head: string; maxSteps: number }>
  | Readonly<{ kind: "machine.run.end"; head: string; steps: number }>
  | Readonly<{ kind: "machine.fault"; head?: string; reason: string }>

export type MachineObserver = (event: MachineTrace | ProcessorTrace) => void

export type MachineOptions = Readonly<{
  memory: Memory
  heads: HeadStorage
  selectModel: ModelSelection
  observe?: MachineObserver
}>

export type RunResult = Readonly<{ head: Address; steps: number }>

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Owns the selected head and schedules Processor frames to completion. */
export class Machine {
  readonly #memory: Memory
  readonly #heads: HeadStorage
  readonly #selectModel: ModelSelection
  readonly #observe: MachineObserver | undefined
  readonly #processor: Processor
  readonly #listeners = new Set<(head: Address) => void>()
  #head: Address | undefined
  #started = false
  #driving = false

  constructor(options: MachineOptions) {
    this.#memory = options.memory
    this.#heads = options.heads
    this.#selectModel = options.selectModel
    this.#observe = options.observe
    this.#processor = new Processor(options.memory, options.observe)
  }

  start(bundle?: Bundle, argument?: Json): Registers {
    if (this.#started) throw new Error("machine is already started")
    const standing = this.#heads.read()
    let restored = false
    if (standing !== undefined) {
      if (bundle !== undefined || argument !== undefined) throw new Error("restored start takes neither Bundle nor argument")
      this.#processor.registers(standing)
      this.#head = standing
      restored = true
    } else {
      if (bundle === undefined) throw new Error("fresh start requires a Bundle")
      const system = importBundle(this.#memory, bundle)
      const head = this.#processor.boot(system, argument)
      this.#commit(head, "boot")
    }
    this.#started = true
    this.#observe?.({ kind: "machine.start", head: this.head.toString(), restored })
    return this.registers
  }

  stop(): void {
    if (this.#driving) throw new Error("cannot stop a running machine")
    this.#started = false
    this.#head = undefined
  }

  get head(): Address {
    const head = this.#head
    if (!this.#started || head === undefined) throw new Error("machine is not started")
    return head
  }

  get registers(): Registers {
    return this.#processor.registers(this.head)
  }

  get terminal(): boolean {
    return this.#processor.terminal(this.head)
  }

  get running(): boolean {
    return this.#driving
  }

  compile(): Context {
    return this.#processor.compile(this.head)
  }

  input(content: Content): Address {
    if (this.#driving) throw new Error("input cannot overtake a running step")
    const head = this.#processor.input(this.head, content)
    this.#commit(head, "input")
    return head
  }

  read(address: Address): Block | undefined {
    return this.#memory.get(address)
  }

  export(root: Address = this.head): Bundle {
    return exportBundle(this.#memory, root)
  }

  import(bundle: Bundle): Address {
    return importBundle(this.#memory, bundle)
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
      const head = await this.#drive(this.head, budget, true, signal)
      this.#observe?.({ kind: "machine.run.end", head: head.toString(), steps: budget.steps })
      return Object.freeze({ head, steps: budget.steps })
    } catch (error) {
      this.#observe?.({ kind: "machine.fault", ...(this.#head === undefined ? {} : { head: this.#head.toString() }), reason: reason(error) })
      throw error
    } finally {
      this.#driving = false
    }
  }

  async #drive(initial: Address, budget: { steps: number; maxSteps: number }, selected: boolean, signal?: AbortSignal): Promise<Address> {
    let head = initial
    while (!this.#processor.terminal(head)) {
      signal?.throwIfAborted()
      const frames = this.#processor.openFrames(head)
      if (frames.length > 0) {
        const children = await this.#parallel(frames, (frame, childSignal) => this.#drive(frame, budget, false, childSignal), signal)
        for (const child of children) {
          head = this.#processor.join(head, child)
          if (selected) this.#commit(head, "join")
        }
        continue
      }
      if (budget.steps >= budget.maxSteps) throw new Error(`machine exceeded ${budget.maxSteps} processor steps`)
      const registers = this.#processor.registers(head)
      const system = this.#processor.system(head)
      this.#observe?.({ kind: "machine.model", head: head.toString(), system: system.toString(), tag: registers.tag.toString(), ...(registers.frame === undefined ? {} : { frame: registers.frame.toString() }) })
      const model = this.#selectModel(system, registers)
      budget.steps += 1
      const generation = await model.generate(this.#processor.compile(head), signal)
      head = this.#processor.step(head, generation)
      if (selected) this.#commit(head, "step")
    }
    return head
  }

  async #parallel<T, R>(values: readonly T[], run: (value: T, signal: AbortSignal) => Promise<R>, parent?: AbortSignal): Promise<readonly R[]> {
    const controller = new AbortController()
    const abort = (): void => controller.abort(parent?.reason)
    if (parent?.aborted === true) abort()
    else parent?.addEventListener("abort", abort, { once: true })
    try {
      const settled = await Promise.allSettled(values.map(async (value) => {
        try {
          return await run(value, controller.signal)
        } catch (error) {
          controller.abort(error)
          throw error
        }
      }))
      const failed = settled.find((result): result is PromiseRejectedResult => result.status === "rejected")
      if (failed !== undefined) throw failed.reason
      return settled.map((result) => (result as PromiseFulfilledResult<R>).value)
    } finally {
      parent?.removeEventListener("abort", abort)
    }
  }

  #commit(head: Address, transition: "boot" | "input" | "step" | "join"): void {
    const before = this.#head
    this.#heads.write(head)
    this.#head = head
    this.#observe?.({ kind: "machine.head", ...(before === undefined ? {} : { before: before.toString() }), after: head.toString(), transition })
    for (const listener of this.#listeners) {
      try { listener(head) } catch { /* observation cannot change lifecycle */ }
    }
  }
}
