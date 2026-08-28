import { Address } from "./memory/address.ts"
import type { Content, Provenance } from "./memory/block.ts"
import { BlockDraft } from "./memory/block.ts"
import type { Bundle } from "./memory/bundle.ts"
import type { Json } from "./memory/codec.ts"
import { CanonicalCodec } from "./memory/codec.ts"
import type { Memory } from "./memory/memory.ts"
import { Payload } from "./memory/payload.ts"
import { Tree } from "./memory/tree.ts"
import type { Model } from "./model/model.ts"
import type { CompilerLimits, Context, Registers } from "./processor/compile.ts"
import {
  Processor,
  type ProcessorProjection,
  type RunResult,
} from "./processor/processor.ts"
import type { HeadPort, LogPort, ToolPort } from "./processor/port.ts"

export type MachineOptions = Readonly<{
  machineId: string
  memory: Memory
  model: Model
  modelName?: string
  tools: ToolPort
  head: HeadPort
  log?: LogPort
  limits: CompilerLimits & Readonly<{ outputWindow: number }>
}>

/** One installation that composes Memory, Processor and connected ports. */
export class Machine {
  readonly machineId: string
  readonly memory: Memory
  readonly #modelName: string
  readonly #tools: ToolPort
  readonly #processor: Processor
  #running = false

  constructor(options: MachineOptions) {
    if (options.machineId === "") throw new Error("machineId must not be empty")
    this.machineId = options.machineId
    this.memory = options.memory
    this.#modelName = options.modelName ?? "model"
    this.#tools = options.tools
    this.#processor = new Processor({
      memory: options.memory,
      model: options.model,
      tools: options.tools,
      head: options.head,
      ...(options.log === undefined ? {} : { log: options.log }),
      limits: options.limits,
    })
    if (this.#modelName === "") throw new Error("modelName must not be empty")
  }

  start(bundle?: Bundle, argument?: Content): Registers {
    let expectedNamespace: Address | undefined
    if (!this.#processor.started) {
      const namespace = bundle === undefined
        ? new Tree().write(this.memory)
        : bundle.closure.roots[0]
      if (namespace === undefined || (bundle !== undefined && bundle.closure.roots.length !== 1)) throw new Error("start bundle must have exactly one namespace root")
      expectedNamespace = namespace
      bundle?.import(this.memory)
      const origin = this.memory.append(BlockDraft.data([], "world"))
      const system = this.#systemOf(namespace) ?? origin
      const tools = this.#tools.definitions as unknown as Json
      const toolTable = this.memory.append(BlockDraft.data([{ kind: "json", value: { tools } }], "world"))
      const argumentBlock = argument === undefined ? undefined : this.memory.append(BlockDraft.data(argument, "world"))
      const tag = this.memory.append(BlockDraft.data([
        { kind: "json", value: {
          system: system.value,
          namespace: namespace.value,
          tools: toolTable.value,
          model: this.#modelName,
          ...(argumentBlock === undefined ? {} : { argument: argumentBlock.value }),
        } },
        { kind: "block", block: system },
        { kind: "block", block: namespace },
        { kind: "block", block: toolTable },
        ...(argumentBlock === undefined ? [] : [{ kind: "block" as const, block: argumentBlock }]),
      ], "world", [origin]))
      this.#processor.start(tag)
    } else {
      if (bundle !== undefined) throw new Error("an existing machine restores from its committed root")
      if (argument !== undefined) throw new Error("restored start cannot carry a new argument")
      this.#processor.start(this.#processor.snapshot())
    }
    this.#verifySystem(this.#processor.registers.tag, expectedNamespace)
    this.#running = true
    return this.#processor.registers
  }

  stop(): void {
    if (!this.#running) return
    this.#running = false
    this.#processor.stop()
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
    return this.#processor.subscribe(listener)
  }

  projection(): ProcessorProjection {
    return this.#runningProcessor().projection()
  }

  subscribeProjection(listener: () => void): () => void {
    return this.#processor.subscribeProjection(listener)
  }

  context(): Context {
    return this.#runningProcessor().context()
  }

  input(content: Content, provenance: Provenance = "world"): Address {
    return this.#runningProcessor().input(content, provenance)
  }

  absorb(door: () => void): void {
    this.#processor.absorb(door)
  }

  run(maxSteps = 256, signal?: AbortSignal, run?: number): Promise<RunResult> {
    return this.#runningProcessor().run(maxSteps, signal, run)
  }

  #runningProcessor(): Processor {
    if (!this.#running) throw new Error("machine is not running")
    return this.#processor
  }

  #systemOf(namespace: Address): Address | undefined {
    const block = this.memory.get(namespace)
    if (block === undefined) throw new Error("namespace root does not stand")
    const system = Tree.from(block).get("system.md")
    if (system === undefined) return undefined
    if (!this.#textual(system)) throw new Error("namespace system.md does not name a textual value")
    return system
  }

  #verifySystem(tag: Address, expectedNamespace?: Address): void {
    const block = this.memory.get(tag)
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
    const argumentValue = configured["argument"]
    if (argumentValue !== undefined) {
      if (typeof argumentValue !== "string") throw new Error("root argument is not an address")
      let argumentAddress: Address
      try {
        argumentAddress = Address.parse(argumentValue)
      } catch {
        throw new Error("root argument is not an address")
      }
      if (!block?.parents.some((parent) => parent.equals(argumentAddress))) throw new Error("root argument is not a typed edge")
      if (this.memory.get(argumentAddress)?.body.kind !== "data") throw new Error("root argument does not name data")
    }
    if (!this.#textual(systemAddress)) throw new Error("root system does not name a textual value")
    if (expectedNamespace !== undefined && !namespaceAddress.equals(expectedNamespace)) throw new Error(`root system requires namespace ${namespaceAddress}, not ${expectedNamespace}`)
    const namespaceBlock = this.memory.get(namespaceAddress)
    if (namespaceBlock === undefined) throw new Error("root namespace does not stand")
    Tree.from(namespaceBlock)
    const toolBlock = this.memory.get(toolAddress)
    const stored = toolBlock?.content.find((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value) && Array.isArray(part.value["tools"]))
    if (stored?.kind !== "json" || !CanonicalCodec.isRecord(stored.value)) throw new Error("root tool table is malformed")
    const tools = this.#tools.definitions as unknown as Json
    if (configured["model"] !== this.#modelName) throw new Error(`root system requires model ${String(configured["model"])}, not ${this.#modelName}`)
    if (codec.stringify(stored.value["tools"] ?? null) !== codec.stringify(tools)) throw new Error("connected tools differ from the root system")
  }

  #textual(address: Address): boolean {
    const block = this.memory.get(address)
    if (block?.body.kind === "data") return true
    if (block?.body.kind !== "bytes") return false
    try {
      Payload.open(this.memory, address).text()
      return true
    } catch {
      return false
    }
  }
}
