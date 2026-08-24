import type { Content } from "../memory/block.ts"
import type { Bundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import type { Model } from "../model/model.ts"
import { Machine, VolatileRoot } from "../machine.ts"
import type { Tools } from "./tool.ts"

export type ProcessSpec = Readonly<{
  bundle: Bundle
  input?: Content
}>

/** Multiple machines over one Merkle memory, each with its own root. */
export class Processes {
  readonly #memory: Memory
  readonly #model: Model
  readonly #tools: Tools
  readonly #held = new Map<string, Machine>()
  #next = 0

  constructor(memory: Memory, model: Model, tools: Tools) {
    this.#memory = memory
    this.#model = model
    this.#tools = tools
  }

  spawn(spec: ProcessSpec): string {
    this.#next += 1
    const id = `p${this.#next}`
    const machine = new Machine({ memory: this.#memory, model: this.#model, tools: this.#tools, root: new VolatileRoot() })
    machine.start(spec.bundle, spec.input)
    this.#held.set(id, machine)
    return id
  }

  machine(id: string): Machine {
    const machine = this.#held.get(id)
    if (machine === undefined) throw new Error(`unknown process ${id}`)
    return machine
  }

  input(id: string, content: Content): string {
    return this.machine(id).input(content).value
  }

  async run(id: string, maxSteps?: number, signal?: AbortSignal): Promise<Readonly<{ head: string; halted: boolean; steps: number }>> {
    const result = await this.machine(id).run(maxSteps, signal)
    return { ...result, head: result.head.value }
  }

  list(): readonly Readonly<{ id: string; head: string }>[] {
    return [...this.#held].map(([id, machine]) => ({ id, head: machine.registers.head.value }))
  }
}
