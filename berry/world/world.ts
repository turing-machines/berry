import type { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Bundle } from "../memory/bundle.ts"
import { observeSafely } from "../memory/observation.ts"
import type { Machine, RunResult } from "../machine.ts"
import type { Context } from "../processor/model.ts"
import type { ExecutionTrace, InputContent, ProcessorStatus } from "../processor/processor.ts"

export type WorldTrace =
  | Readonly<{ kind: "world.input"; head: string }>
  | Readonly<{ kind: "world.run.begin"; head: string }>
  | Readonly<{ kind: "world.run.end"; head: string; steps: number }>
  | Readonly<{ kind: "world.interrupt"; active: boolean; cause: "input" | "operator" }>
  | Readonly<{ kind: "world.fault"; reason: string }>

export type WorldOptions = Readonly<{
  maxSteps: number
  observe?: (event: WorldTrace) => void
  fault?: (error: unknown) => void
}>

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Serializes outside input and cancellation around one Machine. */
export class World {
  readonly #machine: Machine
  readonly #maxSteps: number
  readonly #observe: ((event: WorldTrace) => void) | undefined
  readonly #fault: (error: unknown) => void
  readonly #activity = new Set<(busy: boolean) => void>()
  #tail: Promise<void> = Promise.resolve()
  #active: AbortController | undefined

  constructor(machine: Machine, options: WorldOptions) {
    if (!Number.isSafeInteger(options.maxSteps) || options.maxSteps <= 0) throw new Error("maxSteps must be a positive integer")
    this.#machine = machine
    this.#maxSteps = options.maxSteps
    this.#observe = observeSafely(options.observe)
    this.#fault = observeSafely(options.fault) ?? (() => undefined)
  }

  get head(): Address {
    return this.#machine.head
  }

  get busy(): boolean {
    return this.#active !== undefined
  }

  get status(): ProcessorStatus {
    return this.#machine.status
  }

  trace(): ExecutionTrace {
    return this.#machine.trace()
  }

  compile(): Context {
    return this.#machine.compile()
  }

  read(address: Address): Block | undefined {
    return this.#machine.read(address)
  }

  export(): Bundle {
    return this.#machine.export()
  }

  subscribe(listener: (head: Address) => void): () => void {
    return this.#machine.subscribe(listener)
  }

  subscribeActivity(listener: (busy: boolean) => void): () => void {
    this.#activity.add(listener)
    return () => this.#activity.delete(listener)
  }

  /** Operator input is committed only after the superseded generation drains. */
  input(content: InputContent): Promise<RunResult> {
    this.#abort("input")
    return this.#enqueue(async () => {
      const head = this.#machine.input(content)
      this.#observe?.({ kind: "world.input", head: head.toString() })
      return await this.#run()
    })
  }

  /** Resume standing open work without fabricating an input event. */
  resume(): Promise<RunResult> {
    return this.#enqueue(() => this.#run())
  }

  async interrupt(): Promise<boolean> {
    const active = this.#active
    this.#abort("operator")
    await this.#tail
    return active !== undefined
  }

  async shutdown(): Promise<void> {
    await this.interrupt()
    this.#machine.stop()
  }

  #enqueue(run: () => Promise<RunResult>): Promise<RunResult> {
    const pending = this.#tail.then(run)
    this.#tail = pending.then(() => undefined, () => undefined)
    return pending
  }

  #abort(cause: "input" | "operator"): void {
    const active = this.#active
    this.#observe?.({ kind: "world.interrupt", active: active !== undefined, cause })
    active?.abort(new DOMException(cause === "input" ? "superseded by input" : "interrupted", "AbortError"))
  }

  async #run(): Promise<RunResult> {
    const controller = new AbortController()
    this.#active = controller
    this.#notifyActivity(true)
    this.#observe?.({ kind: "world.run.begin", head: this.head.toString() })
    try {
      const result = await this.#machine.run(this.#maxSteps, controller.signal)
      this.#observe?.({ kind: "world.run.end", head: result.head.toString(), steps: result.steps })
      return result
    } catch (error) {
      if (!controller.signal.aborted) {
        this.#observe?.({ kind: "world.fault", reason: reason(error) })
        this.#fault(error)
      }
      throw error
    } finally {
      if (this.#active === controller) this.#active = undefined
      this.#notifyActivity(false)
    }
  }

  #notifyActivity(busy: boolean): void {
    for (const listener of this.#activity) {
      try { listener(busy) } catch { /* observation cannot change lifecycle */ }
    }
  }
}
