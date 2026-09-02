import { Address } from "./memory/address.ts"
import type { Content, Provenance } from "./memory/block.ts"
import { Block, BlockDraft, isTrace } from "./memory/block.ts"
import { Bundle } from "./memory/bundle.ts"
import type { Json } from "./memory/codec.ts"
import { CanonicalCodec } from "./memory/codec.ts"
import type { Memory } from "./memory/memory.ts"
import { Payload } from "./memory/payload.ts"
import { Tree } from "./memory/tree.ts"
import type { Model } from "./model/model.ts"
import { declarationValueOf, type CompilerLimits, type Context, type Registers } from "./processor/compile.ts"
import {
  Processor,
  type RunResult,
  type StepObserver,
} from "./processor/processor.ts"
import type { HeadPort, LogPort, Price, Resources, Spent, ToolPort, Wall } from "./processor/port.ts"

/** THE MODEL ASSEMBLY: one catalog entry as the machine wears it — the
 * name the root declaration states, the wire, the compiler's windows, and
 * the declared capabilities. Birth wears one; selection swaps the whole,
 * never a part. */
export type ModelAssembly = Readonly<{
  modelName: string
  model: Model
  limits: CompilerLimits & Readonly<{ outputWindow: number }>
  /** THE RESOURCE TABLE (§12) this assembly runs under — flows with walls,
   * capacities with ceilings — recorded in the declaration beside the
   * windows; absent means the run budget alone. */
  resources?: Resources
  /** the price row of the catalog entry, USD per million tokens — the one
   * basis of a cost; absent means the cost is of unknown basis */
  price?: Price
  /** THE CAPABILITIES DECLARATION (the canon of the era: a session opens
   * by declaring what it can do): composition's auto-derived record of the
   * assembly — the model's modalities and windows, the computer's
   * projection. Recorded at birth beside the tool table and rendered in
   * the window, so the machine reads what it can do from the record
   * instead of guessing. */
  capabilities?: Json
}>

type MachineOptions = Omit<ModelAssembly, "modelName"> & Readonly<{
  machineId: string
  memory: Memory
  modelName?: string
  tools: ToolPort
  head: HeadPort
  /** Installation lifecycle for a fresh complete physical namespace. Memory
   * and head remain the active delegates after stage activation. */
  epochs?: EpochPort
  log?: LogPort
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
  #assembly: ModelAssembly
  readonly #tools: ToolPort
  readonly #epochs: EpochPort | undefined
  readonly #log: LogPort | undefined
  #processor: Processor
  readonly #listeners = new Set<(head: Address) => void>()
  readonly #projectionListeners = new Set<() => void>()
  #releaseHead: (() => void) | undefined
  #releaseProjection: (() => void) | undefined
  #absorbDoor: (() => void) | undefined
  #wakeDoor: (() => void) | undefined
  #guardDoor: (() => Wall | undefined) | undefined
  #running = false

  constructor(options: MachineOptions) {
    if (options.machineId === "") throw new Error("machineId must not be empty")
    this.machineId = options.machineId
    this.memory = options.memory
    this.#assembly = {
      modelName: options.modelName ?? "model",
      model: options.model,
      limits: options.limits,
      ...(options.resources === undefined ? {} : { resources: options.resources }),
      ...(options.price === undefined ? {} : { price: options.price }),
      ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
    }
    this.#tools = options.tools
    this.#epochs = options.epochs
    this.#log = options.log
    this.#processor = this.#newProcessor(this.memory, options.head)
    this.#observeProcessor()
    if (this.#assembly.modelName === "") throw new Error("modelName must not be empty")
  }

  #newProcessor(memory: Memory, head: HeadPort): Processor {
    return new Processor({
      memory,
      model: this.#assembly.model,
      tools: this.#tools,
      head,
      ...(this.#log === undefined ? {} : { log: this.#log }),
      limits: this.#assembly.limits,
      ...(this.#assembly.resources === undefined ? {} : { resources: this.#assembly.resources }),
    })
  }

  /** Machine owns observer continuity across an epoch processor replacement;
   * clients subscribe to the installation, never one ephemeral executor. */
  #observeProcessor(): void {
    this.#releaseHead?.()
    this.#releaseProjection?.()
    this.#releaseHead = this.#processor.subscribe((head) => this.#publish(this.#listeners, head))
    this.#releaseProjection = this.#processor.subscribeProjection(() => this.#publish(this.#projectionListeners, undefined))
    if (this.#absorbDoor !== undefined) this.#processor.absorb(this.#absorbDoor)
    if (this.#wakeDoor !== undefined) this.#processor.wake(this.#wakeDoor)
    if (this.#guardDoor !== undefined) this.#processor.guard(this.#guardDoor)
  }

  /** Observers do not participate in lifecycle: a throwing listener loses
   * that one notification and nothing else. */
  #publish<T>(listeners: Iterable<(value: T) => void>, value: T): void {
    for (const listener of listeners) {
      try {
        listener(value)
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
    const capabilities = this.#assembly.capabilities
    const capabilityBlock = capabilities === undefined ? undefined : this.memory.append(BlockDraft.data([{ kind: "json", value: { capabilities } }], "world"))
    const argumentBlock = argument === undefined ? undefined : this.memory.append(BlockDraft.data(argument, "world"))
    const edges = Address.unique([system, namespace, toolTable, capabilityBlock, argumentBlock].filter((held): held is Address => held !== undefined))
      .filter((held) => !held.equals(ground))
    return this.memory.append(BlockDraft.data([
      { kind: "json", value: {
        system: system.value,
        namespace: namespace.value,
        tools: toolTable.value,
        model: this.#assembly.modelName,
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
    const configured = this.#configuration(registers.tag)
    if (configured === undefined) throw new Error("standing root has no configuration")
    const codec = new CanonicalCodec()
    const tools = this.#tools.definitions as unknown as Json
    const storedTools = typeof configured["tools"] === "string" ? this.#recordedJson(configured["tools"], "tools") : undefined
    const storedCapabilities = typeof configured["capabilities"] === "string" ? this.#recordedJson(configured["capabilities"], "capabilities") : null
    const settled =
      configured["namespace"] === namespace.value &&
      configured["model"] === this.#assembly.modelName &&
      codec.stringify(storedTools ?? null) === codec.stringify(tools) &&
      codec.stringify(storedCapabilities) === codec.stringify(this.#assembly.capabilities ?? null)
    if (settled) return namespace
    bundle.import(this.memory)
    // An unfinished call below the standing head stays unanswered in the
    // record — dead work a redeclared line never revisits, the same fate
    // a rebirth dealt it, with the record now stating both declarations.
    this.#processor.redeclare(this.#declare(namespace, registers.head))
    return namespace
  }

  /** The standing root's configuration: the json record its declaration leads with. */
  #configuration(tag: Address): Readonly<Record<string, Json>> | undefined {
    const value = this.memory.get(tag)?.content[0]
    return value?.kind === "json" && CanonicalCodec.isRecord(value.value) ? value.value : undefined
  }

  #recordedJson(address: string, field: string): Json {
    const value = declarationValueOf(this.memory.get(Address.parse(address)), field)
    if (value === undefined) throw new Error(`standing root ${field} are malformed`)
    return value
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
      if (entry instanceof Block && isTrace(entry.body)) {
        throw new Error(`epoch namespace reaches trace block ${entry.address}`)
      }
    }

    const stage = this.#epochs.stage()
    const staged = new Machine({
      machineId: this.machineId,
      memory: stage.memory,
      ...this.#assembly,
      tools: this.#tools,
      head: stage.head,
      ...(this.#log === undefined ? {} : { log: this.#log }),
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
    this.#publish(this.#listeners, registers.head)
    this.#publish(this.#projectionListeners, undefined)
    return registers
  }

  /** THE MODEL SELECTION — the operator's act, accepted at any moment: the
   * machine wears another assembly and states it as one fresh root
   * declaration on the standing line, the shape power-on reconciliation
   * appends (a restart under the selected assembly then reconciles to
   * nothing). The executor is not rebuilt: its organ moves in place, a
   * cycle in flight keeps the organ it started under, and the next cycle on
   * any line runs under the new one. The register fold keeps the window's
   * ground, so the conversation continues under the new model. */
  select(assembly: ModelAssembly): Registers {
    if (!this.#running) throw new Error("machine is not running")
    if (assembly.modelName === "") throw new Error("modelName must not be empty")
    const registers = this.#processor.registers
    const spoken = this.#configuration(registers.tag)?.["namespace"]
    const namespace = typeof spoken === "string" ? Address.of(spoken) : undefined
    if (namespace === undefined) throw new Error("standing root names no namespace")
    this.#assembly = assembly
    this.#processor.assemble(assembly.model, assembly.limits, assembly.resources ?? {})
    const declared = this.#processor.redeclare(this.#declare(namespace, registers.head))
    this.#publish(this.#projectionListeners, undefined)
    return declared
  }

  /** THE RESEED — the operator's act on a running machine, at any moment:
   * the seed outside the machine grew (a package bound under a label) or
   * shrank, and the standing line reconciles to it now, exactly as power-on
   * does — one fresh declaration when the namespace differs, nothing when
   * it does not. The executor is not rebuilt; the window's ground survives. */
  reseed(bundle: Bundle): Registers {
    if (!this.#running) throw new Error("machine is not running")
    this.#reconcile(bundle)
    this.#publish(this.#projectionListeners, undefined)
    return this.#processor.registers
  }

  get quiescent(): boolean {
    return this.#running && this.#processor.quiescent
  }

  get modelName(): string {
    return this.#assembly.modelName
  }

  /** The declared resource table the machine runs under. */
  get resources(): Resources {
    return this.#assembly.resources ?? {}
  }

  /** The declared price row, when the catalog entry states one. */
  get price(): Price | undefined {
    return this.#assembly.price
  }

  /** The output window of the standing organ — the margin a token contract
   * keeps before its wall, since one cycle may spend at most this much. */
  get outputWindow(): number {
    return this.#assembly.limits.outputWindow
  }

  /** THE SPEND of the standing contract: the top line and its live children. */
  spent(): Spent {
    return this.#runningProcessor().spent()
  }

  /** The spend of one line from its own start — a frame's cost. */
  spentAt(head: Address): Spent {
    return this.#runningProcessor().spentAt(head)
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

  /** THE GUARD DOOR: the world's own wall predicate, asked before every
   * cycle beside the contract's flows — the progress guard's policy stays
   * outside while its enforcement stands at the cycle boundary. */
  guard(door: () => Wall | undefined): void {
    if (this.#guardDoor !== undefined) throw new Error("the guard door is already connected")
    this.#guardDoor = door
    this.#processor.guard(door)
  }

  openWork(): boolean {
    return this.#running && this.#processor.openWork()
  }

  run(maxSteps: number, signal?: AbortSignal, run?: number, observeStep?: StepObserver): Promise<RunResult> {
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
    const configured = this.#configuration(tag)
    if (configured === undefined) throw new Error("root system has no configuration")
    const codec = new CanonicalCodec()
    // One law for every root field: it names an address recorded as a
    // typed edge of the declaration.
    const role = (name: "system" | "namespace" | "tools" | "capabilities" | "argument"): Address => {
      const held = configured[name]
      if (held === undefined) throw new Error(`root has no ${name} address`)
      if (typeof held !== "string") throw new Error(`root ${name} is not an address`)
      const address = Address.of(held)
      if (address === undefined) throw new Error(`root ${name} is not an address`)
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
      const held = this.#recordedJson(capabilityAddress.value, "capabilities")
      if (codec.stringify(held) !== codec.stringify(this.#assembly.capabilities ?? null)) throw new Error("assembled capabilities differ from the root system")
    }
    const argumentAddress = optional("argument")
    if (argumentAddress !== undefined && this.memory.get(argumentAddress)?.body.kind !== "data") throw new Error("root argument does not name data")
    if (!this.#textual(systemAddress)) throw new Error("root system does not name a textual value")
    if (expectedNamespace !== undefined && !namespaceAddress.equals(expectedNamespace)) throw new Error(`root system requires namespace ${namespaceAddress}, not ${expectedNamespace}`)
    const namespaceBlock = this.memory.get(namespaceAddress)
    if (namespaceBlock === undefined) throw new Error("root namespace does not stand")
    Tree.from(namespaceBlock)
    const stored = this.#recordedJson(toolAddress.value, "tools")
    if (!Array.isArray(stored)) throw new Error("root tool table is malformed")
    const tools = this.#tools.definitions as unknown as Json
    if (configured["model"] !== this.#assembly.modelName) throw new Error(`root system requires model ${String(configured["model"])}, not ${this.#assembly.modelName}`)
    if (codec.stringify(stored) !== codec.stringify(tools)) throw new Error("connected tools differ from the root system")
  }

  /** A value the window can speak: data, or a payload of a textual media type. */
  #textual(address: Address): boolean {
    const block = this.memory.get(address)
    return block?.body.kind === "data" || (block?.body.kind === "bytes" && Payload.textual(block.body.mediaType))
  }
}
