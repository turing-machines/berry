import { Address } from "./memory/address.ts"
import type { Content, Provenance } from "./memory/block.ts"
import { BlockDraft } from "./memory/block.ts"
import type { Bundle } from "./memory/bundle.ts"
import type { Json } from "./memory/codec.ts"
import { CanonicalCodec } from "./memory/codec.ts"
import type { Memory } from "./memory/memory.ts"
import { Tree } from "./memory/tree.ts"
import type { Model } from "./model/model.ts"
import type { CompilerLimits, Context, Registers } from "./processor/compile.ts"
import { Processor, ProcessorFault, type StepResult } from "./processor/processor.ts"
import type { Tools } from "./world/tool.ts"

export interface RootCell {
  read(): Address | undefined
  write(address: Address): void
}

export class VolatileRoot implements RootCell {
  #address: Address | undefined

  read(): Address | undefined {
    return this.#address
  }

  write(address: Address): void {
    this.#address = address
  }
}

export type MachineOptions = Readonly<{
  memory: Memory
  model: Model
  modelName?: string
  tools: Tools
  root: RootCell
  limits?: Partial<CompilerLimits & Readonly<{ outputWindow: number }>>
}>

/** One configured language machine with a durable commit cursor. */
export class Machine {
  readonly memory: Memory
  readonly #model: Model
  readonly #modelName: string
  readonly #tools: Tools
  readonly #root: RootCell
  readonly #limits: MachineOptions["limits"]
  readonly #listeners = new Set<(head: Address) => void>()
  #processor: Processor | undefined

  constructor(options: MachineOptions) {
    this.memory = options.memory
    this.#model = options.model
    this.#modelName = options.modelName ?? "model"
    this.#tools = options.tools
    this.#root = options.root
    this.#limits = options.limits
    if (this.#modelName === "") throw new Error("modelName must not be empty")
  }

  start(bundle?: Bundle, input?: Content): Registers {
    let head = this.#root.read()
    let expectedNamespace: Address | undefined
    if (head === undefined) {
      const namespace = bundle === undefined
        ? new Tree().write(this.memory)
        : bundle.closure.roots[0]
      if (namespace === undefined || (bundle !== undefined && bundle.closure.roots.length !== 1)) throw new Error("start bundle must have exactly one namespace root")
      expectedNamespace = namespace
      bundle?.install(this.memory)
      const system = this.#systemOf(namespace) ?? this.memory.append(BlockDraft.data([], "world"))
      const tools = this.#tools.definitions as unknown as Json
      const toolTable = this.memory.append(BlockDraft.data([{ kind: "json", value: { tools } }], "world"))
      const tag = this.memory.append(BlockDraft.data([
        { kind: "json", value: { system: system.value, namespace: namespace.value, tools: toolTable.value, model: this.#modelName } },
        { kind: "block", block: system },
        { kind: "block", block: namespace },
        { kind: "block", block: toolTable },
      ], "world"))
      head = input === undefined ? tag : this.memory.append(BlockDraft.input(input, tag, tag))
      this.#root.write(head)
    } else {
      if (bundle !== undefined) throw new Error("an existing machine restores from its committed root")
      if (input !== undefined) throw new Error("restored start cannot carry new input")
    }
    this.#processor = new Processor({ memory: this.memory, model: this.#model, head, ...(this.#limits === undefined ? {} : { limits: this.#limits }) })
    this.#verifySystem(this.#processor.registers.tag, expectedNamespace)
    return this.#processor.registers
  }

  get modelName(): string {
    return this.#modelName
  }

  get registers(): Registers {
    return this.#runningProcessor().registers
  }

  get halted(): boolean {
    return this.#runningProcessor().halted
  }

  subscribe(listener: (head: Address) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  context(): Context {
    return this.#runningProcessor().context()
  }

  input(content: Content, provenance: Provenance = "world"): Address {
    const processor = this.#runningProcessor()
    const address = this.memory.append(BlockDraft.input(content, processor.registers.tag, processor.registers.head, provenance))
    processor.restore(address)
    this.#commit(address)
    return address
  }

  async run(maxSteps = 256, signal?: AbortSignal): Promise<Readonly<{ head: Address; halted: boolean; steps: number }>> {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    const processor = this.#runningProcessor()
    let steps = 0
    while (steps < maxSteps) {
      let result: StepResult
      try {
        result = await processor.step(signal)
      } catch (error) {
        this.#trap(processor, error, signal)
      }
      steps += 1
      this.#commit(result.head)
      if (result.requests !== undefined) {
        try {
          const settlement = await this.#tools.service(processor, result.requests, signal)
          this.#commit(processor.snapshot())
          settlement.commit()
        } catch (error) {
          this.#trap(processor, error, signal)
        }
      }
      if (result.halted) return { head: processor.snapshot(), halted: true, steps }
    }
    const head = processor.exhaust(maxSteps)
    this.#commit(head)
    return { head, halted: processor.halted, steps }
  }

  #trap(processor: Processor, error: unknown, signal?: AbortSignal): never {
    if (signal?.aborted === true) throw error
    const fault = error instanceof ProcessorFault
      ? error
      : new ProcessorFault("processor_failed", "the processor cycle failed", { cause: error })
    this.#commit(processor.trap(fault))
    throw fault
  }

  #commit(head: Address): void {
    this.#root.write(head)
    for (const listener of this.#listeners) {
      try {
        listener(head)
      } catch {
        /* observers do not participate in commit */
      }
    }
  }

  #runningProcessor(): Processor {
    if (this.#processor === undefined) throw new Error("machine has not started")
    return this.#processor
  }

  #systemOf(namespace: Address): Address | undefined {
    const block = this.memory.read(namespace)
    if (block === undefined) throw new Error("namespace root does not stand")
    const system = Tree.from(block).get("system.md")
    if (system === undefined) return undefined
    if (this.memory.read(system)?.body.kind !== "data") throw new Error("namespace system.md does not name a text block")
    return system
  }

  #verifySystem(tag: Address, expectedNamespace?: Address): void {
    const block = this.memory.read(tag)
    const value = block?.content.find((part) => part.kind === "json")
    if (value?.kind !== "json" || typeof value.value !== "object" || value.value === null || Array.isArray(value.value)) throw new Error("root system has no configuration")
    const configured = value.value as Readonly<Record<string, Json>>
    const codec = new CanonicalCodec()
    const role = (name: "system" | "namespace" | "tools"): Address => {
      const held = configured[name]
      if (typeof held !== "string") throw new Error(`root has no ${name} address`)
      let address: Address
      try {
        address = Address.parse(held)
      } catch {
        throw new Error(`root ${name} is not an address`)
      }
      if (!block?.parents.some((parent) => parent.equals(address))) throw new Error(`root ${name} is not a typed edge`)
      return address
    }
    const systemAddress = role("system")
    const namespaceAddress = role("namespace")
    const toolAddress = role("tools")
    if (this.memory.read(systemAddress)?.body.kind !== "data") throw new Error("root system does not name a data block")
    if (expectedNamespace !== undefined && !namespaceAddress.equals(expectedNamespace)) throw new Error(`root system requires namespace ${namespaceAddress}, not ${expectedNamespace}`)
    const namespaceBlock = this.memory.read(namespaceAddress)
    if (namespaceBlock === undefined) throw new Error("root namespace does not stand")
    Tree.from(namespaceBlock)
    const toolBlock = this.memory.read(toolAddress)
    const stored = toolBlock?.content.find((part) => part.kind === "json" && codec.isRecord(part.value) && Array.isArray(part.value["tools"]))
    if (stored?.kind !== "json" || !codec.isRecord(stored.value)) throw new Error("root tool table is malformed")
    const tools = this.#tools.definitions as unknown as Json
    if (configured["model"] !== this.#modelName) throw new Error(`root system requires model ${String(configured["model"])}, not ${this.#modelName}`)
    if (codec.stringify(stored.value["tools"] ?? null) !== codec.stringify(tools)) throw new Error("connected tools differ from the root system")
  }
}
