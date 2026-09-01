import { Address } from "./memory/address.ts"
import type { Content, Provenance } from "./memory/block.ts"
import { Block, BlockDraft } from "./memory/block.ts"
import { Bundle } from "./memory/bundle.ts"
import type { Json } from "./memory/codec.ts"
import { CanonicalCodec } from "./memory/codec.ts"
import type { Memory } from "./memory/memory.ts"
import { Payload } from "./memory/payload.ts"
import { Tree } from "./memory/tree.ts"
import type { Model } from "./model/model.ts"
import type { CompilerLimits, Context, Registers } from "./processor/compile.ts"
import {
  Processor,
  type RunResult,
  type StepObserver,
} from "./processor/processor.ts"
import type { HeadPort, LogPort, ToolPort } from "./processor/port.ts"

export type MachineOptions = Readonly<{
  machineId: string
  memory: Memory
  model: Model
  modelName?: string
  tools: ToolPort
  head: HeadPort
  /** Installation lifecycle for a fresh complete physical namespace. Memory
   * and head remain the active delegates after stage activation. */
  epochs?: EpochPort
  log?: LogPort
  limits: CompilerLimits & Readonly<{ outputWindow: number }>
  /** THE CAPABILITIES DECLARATION (the canon of the era: a session opens
   * by declaring what it can do): composition's auto-derived record of the
   * assembly — the model's modalities and windows, the computer's
   * projection. Recorded at birth beside the tool table and rendered in
   * the window, so the machine reads what it can do from the record
   * instead of guessing. */
  capabilities?: Json
}>

export type EpochStage = Readonly<{
  memory: Memory
  head: HeadPort
  activate(): void
}>

export interface EpochPort extends HeadPort {
  readonly active: string
  stage(): EpochStage
}

/** One installation that composes Memory, Processor and connected ports. */
export class Machine {
  readonly machineId: string
  readonly memory: Memory
  readonly #model: Model
  readonly #modelName: string
  readonly #tools: ToolPort
  readonly #epochs: EpochPort | undefined
  readonly #log: LogPort | undefined
  readonly #limits: CompilerLimits & Readonly<{ outputWindow: number }>
  readonly #capabilities: Json | undefined
  #processor: Processor
  readonly #listeners = new Set<(head: Address) => void>()
  readonly #projectionListeners = new Set<() => void>()
  #releaseHead: (() => void) | undefined
  #releaseProjection: (() => void) | undefined
  #absorbDoor: (() => void) | undefined
  #wakeDoor: (() => void) | undefined
  #running = false

  constructor(options: MachineOptions) {
    if (options.machineId === "") throw new Error("machineId must not be empty")
    this.machineId = options.machineId
    this.memory = options.memory
    this.#model = options.model
    this.#modelName = options.modelName ?? "model"
    this.#tools = options.tools
    this.#epochs = options.epochs
    this.#log = options.log
    this.#limits = options.limits
    this.#capabilities = options.capabilities
    this.#processor = this.#newProcessor(this.memory, options.head)
    this.#observeProcessor()
    if (this.#modelName === "") throw new Error("modelName must not be empty")
  }

  #newProcessor(memory: Memory, head: HeadPort): Processor {
    return new Processor({
      memory,
      model: this.#model,
      tools: this.#tools,
      head,
      ...(this.#log === undefined ? {} : { log: this.#log }),
      limits: this.#limits,
    })
  }

  /** Machine owns observer continuity across an epoch processor replacement;
   * clients subscribe to the installation, never one ephemeral executor. */
  #observeProcessor(): void {
    this.#releaseHead?.()
    this.#releaseProjection?.()
    this.#releaseHead = this.#processor.subscribe((head) => this.#publishHead(head))
    this.#releaseProjection = this.#processor.subscribeProjection(() => this.#publishProjection())
    if (this.#absorbDoor !== undefined) this.#processor.absorb(this.#absorbDoor)
    if (this.#wakeDoor !== undefined) this.#processor.wake(this.#wakeDoor)
  }

  #publishHead(head: Address): void {
    for (const listener of this.#listeners) {
      try {
        listener(head)
      } catch {
        /* observers do not participate in lifecycle */
      }
    }
  }

  #publishProjection(): void {
    for (const listener of this.#projectionListeners) {
      try {
        listener()
      } catch {
        /* observers do not participate in lifecycle */
      }
    }
  }

  start(bundle?: Bundle, argument?: Content): Registers {
    let expectedNamespace: Address | undefined
    if (!this.#processor.started) {
      const namespace = bundle === undefined
        ? new Tree().write(this.memory)
        : this.#namespaceOf(bundle)
      expectedNamespace = namespace
      bundle?.import(this.memory)
      const origin = this.memory.append(BlockDraft.data([], "world"))
      this.#processor.start(this.#declare(namespace, origin, argument))
    } else {
      if (argument !== undefined) throw new Error("restored start cannot carry a new argument")
      this.#processor.start(this.#processor.snapshot())
      // THE RECONCILIATION (the legacy's law, this architecture's shape):
      // power-on compares the standing root declaration with the machine
      // as assembled — the seed's namespace, the connected tools, the
      // capabilities, the model. A differing assembly appends a FRESH
      // declaration on the standing line instead of demanding rebirth:
      // the same block shape as birth, parents[0] the standing head. The
      // register fold preserves the prior window ground, so the record and
      // the visible window both survive the new tag. An unchanged
      // assembly appends nothing.
      if (bundle !== undefined) expectedNamespace = this.#reconcile(bundle)
    }
    this.#verifySystem(this.#processor.registers.tag, expectedNamespace)
    this.#running = true
    return this.#processor.registers
  }

  #namespaceOf(bundle: Bundle): Address {
    const namespace = bundle.closure.roots[0]
    if (namespace === undefined || bundle.closure.roots.length !== 1) throw new Error("start bundle must have exactly one namespace root")
    return namespace
  }

  /** The root declaration, one shape for birth and redeclaration: it names
   * its system, namespace, tool table, model and capabilities as typed edges.
   * parents[0] roots the lineage — birth's empty origin, or the standing head.
   * The register fold, not the event, determines the window ground. */
  #declare(namespace: Address, ground: Address, argument?: Content): Address {
    const system = this.#systemOf(namespace) ?? ground
    const tools = this.#tools.definitions as unknown as Json
    const toolTable = this.memory.append(BlockDraft.data([{ kind: "json", value: { tools } }], "world"))
    const capabilityBlock = this.#capabilities === undefined ? undefined : this.memory.append(BlockDraft.data([{ kind: "json", value: { capabilities: this.#capabilities } }], "world"))
    const argumentBlock = argument === undefined ? undefined : this.memory.append(BlockDraft.data(argument, "world"))
    const edges = [system, namespace, toolTable, capabilityBlock, argumentBlock]
      .filter((held): held is Address => held !== undefined)
      .filter((held, at, all) => all.findIndex((other) => other.equals(held)) === at && !held.equals(ground))
    return this.memory.append(BlockDraft.data([
      { kind: "json", value: {
        system: system.value,
        namespace: namespace.value,
        tools: toolTable.value,
        model: this.#modelName,
        ...(capabilityBlock === undefined ? {} : { capabilities: capabilityBlock.value }),
        ...(argumentBlock === undefined ? {} : { argument: argumentBlock.value }),
      } },
      ...edges.map((held) => ({ kind: "block" as const, block: held })),
    ], "world", [ground]))
  }

  /** Power-on reconciliation: answer the namespace the tag must now
   * name. No drift appends nothing; any drift appends one fresh
   * declaration and moves the selected head onto it. */
  #reconcile(bundle: Bundle): Address {
    const namespace = this.#namespaceOf(bundle)
    const registers = this.#processor.registers
    const standing = this.memory.get(registers.tag)
    const value = standing?.content.find((part) => part.kind === "json")
    if (value?.kind !== "json" || !CanonicalCodec.isRecord(value.value)) throw new Error("standing root has no configuration")
    const configured = value.value as Readonly<Record<string, Json>>
    const codec = new CanonicalCodec()
    const tools = this.#tools.definitions as unknown as Json
    const storedTools = typeof configured["tools"] === "string" ? this.#recordedJson(configured["tools"], "tools") : undefined
    const storedCapabilities = typeof configured["capabilities"] === "string" ? this.#recordedJson(configured["capabilities"], "capabilities") : null
    const settled =
      configured["namespace"] === namespace.value &&
      configured["model"] === this.#modelName &&
      codec.stringify(storedTools ?? null) === codec.stringify(tools) &&
      codec.stringify(storedCapabilities) === codec.stringify(this.#capabilities ?? null)
    if (settled) return namespace
    bundle.import(this.memory)
    // An unfinished call below the standing head stays unanswered in the
    // record — dead work a redeclared line never revisits, the same fate
    // a rebirth dealt it, with the record now stating both declarations.
    this.#processor.redeclare(this.#declare(namespace, registers.head))
    return namespace
  }

  #recordedJson(address: string, field: string): Json {
    const parsed = Address.parse(address)
    const held = this.memory.get(parsed)?.content.find((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value) && part.value[field] !== undefined)
    if (held?.kind !== "json" || !CanonicalCodec.isRecord(held.value)) throw new Error(`standing root ${field} are malformed`)
    return held.value[field] ?? null
  }

  stop(): void {
    if (!this.#running) return
    this.#running = false
    this.#processor.stop()
  }

  /** Start a new complete execution epoch from one independent namespace
   * value closure. All fallible graph construction happens before the active
   * selector moves; after activation this installation's Memory and HeadPort
   * delegates expose the staged namespace. */
  rotate(namespace: Address): Registers {
    if (!this.#running) throw new Error("machine is not running")
    if (this.#epochs === undefined) throw new Error("machine has no epoch lifecycle")
    if (!this.#processor.quiescent) throw new Error("epoch rotation requires a quiescent processor")

    const namespaceBlock = this.memory.get(namespace)
    if (namespaceBlock === undefined) throw new Error("epoch namespace does not stand")
    Tree.from(namespaceBlock)
    const bundle = Bundle.export(this.memory, [namespace])
    for (const entry of bundle.closure.entries) {
      if (entry instanceof Block && entry.body.kind !== "data" && entry.body.kind !== "bytes") {
        throw new Error(`epoch namespace reaches trace block ${entry.address}`)
      }
    }

    const stage = this.#epochs.stage()
    const staged = new Machine({
      machineId: this.machineId,
      memory: stage.memory,
      model: this.#model,
      modelName: this.#modelName,
      tools: this.#tools,
      head: stage.head,
      ...(this.#capabilities === undefined ? {} : { capabilities: this.#capabilities }),
      ...(this.#log === undefined ? {} : { log: this.#log }),
      limits: this.#limits,
    })
    const prepared = staged.start(bundle)
    staged.stop()

    stage.activate()
    this.#processor.stop()
    const selected = this.#epochs.read()
    if (selected?.equals(prepared.head) !== true || !this.memory.contains(prepared.head)) {
      throw new Error("activated epoch does not expose its prepared head")
    }
    this.#processor = this.#newProcessor(this.memory, this.#epochs)
    this.#observeProcessor()
    const registers = this.#processor.start(prepared.head)
    this.#publishHead(registers.head)
    this.#publishProjection()
    return registers
  }

  get quiescent(): boolean {
    return this.#running && this.#processor.quiescent
  }

  get modelName(): string {
    return this.#modelName
  }

  /** Physical availability domain, not a Processor register. Ephemeral
   * compositions use their nominal machine identity as their one epoch. */
  get epoch(): string {
    return this.#epochs?.active ?? this.machineId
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

  projection(): readonly Address[] {
    return this.#runningProcessor().projection()
  }


  subscribeProjection(listener: () => void): () => void {
    this.#projectionListeners.add(listener)
    return () => this.#projectionListeners.delete(listener)
  }

  context(): Context {
    return this.#runningProcessor().context()
  }

  input(content: Content, provenance: Provenance = "world"): Address {
    return this.#runningProcessor().input(content, provenance)
  }

  absorb(door: () => void): void {
    if (this.#absorbDoor !== undefined) throw new Error("the absorb door is already connected")
    this.#absorbDoor = door
    this.#processor.absorb(door)
  }

  wake(door: () => void): void {
    if (this.#wakeDoor !== undefined) throw new Error("the wake door is already connected")
    this.#wakeDoor = door
    this.#processor.wake(door)
  }

  get quiet(): boolean {
    return this.#processor.quiet
  }

  openWork(): boolean {
    return this.#running && this.#processor.openWork()
  }

  run(maxSteps = 256, signal?: AbortSignal, run?: number, observeStep?: StepObserver): Promise<RunResult> {
    return this.#runningProcessor().run(maxSteps, signal, run, observeStep)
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
    // One law for every root field: it names an address recorded as a
    // typed edge of the declaration.
    const role = (name: "system" | "namespace" | "tools" | "capabilities" | "argument"): Address => {
      const held = configured[name]
      if (held === undefined) throw new Error(`root has no ${name} address`)
      if (typeof held !== "string") throw new Error(`root ${name} is not an address`)
      let address: Address
      try {
        address = Address.parse(held)
      } catch {
        throw new Error(`root ${name} is not an address`)
      }
      if (!block?.parents.some((parent) => parent.equals(address))) throw new Error(`root ${name} is not a typed edge`)
      return address
    }
    const optional = (name: "capabilities" | "argument"): Address | undefined => configured[name] === undefined ? undefined : role(name)
    const systemAddress = role("system")
    const namespaceAddress = role("namespace")
    const toolAddress = role("tools")
    // The recorded capabilities are the assembly's own claim: a differing
    // assembly cannot silently inhabit the record. A stored past without
    // the role restores under any assembly — the check reads only what
    // the record states.
    const capabilityAddress = optional("capabilities")
    if (capabilityAddress !== undefined) {
      const held = this.memory.get(capabilityAddress)?.content.find((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value) && part.value["capabilities"] !== undefined)
      if (held?.kind !== "json" || !CanonicalCodec.isRecord(held.value)) throw new Error("root capabilities are malformed")
      if (codec.stringify(held.value["capabilities"] ?? null) !== codec.stringify(this.#capabilities ?? null)) throw new Error("assembled capabilities differ from the root system")
    }
    const argumentAddress = optional("argument")
    if (argumentAddress !== undefined && this.memory.get(argumentAddress)?.body.kind !== "data") throw new Error("root argument does not name data")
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
