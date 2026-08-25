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
import { Processor, ProcessorFault, type StepResult, type ToolRequest } from "./processor/processor.ts"
import type { Tools } from "./world/tool.ts"

type Settlement = Readonly<{ commit(): void; abandon(): void }>
type Answer = Settlement & Readonly<{ content: Content }>

export type MachineFrameState = Readonly<{
  frame: Address
  state: "current" | "suspended" | "returned"
}>

export type MachineProjection = Readonly<{
  heads: readonly Address[]
  frames: readonly MachineFrameState[]
}>

type FrameObservation = {
  frame: Address
  processor: Processor
  state: MachineFrameState["state"]
  value?: Address
}

export interface RootCell {
  read(): Address | undefined
  write(address: Address): void
}

/** The sole diagnostics boundary. Implementations observe transitions but
 * never participate in them; composition supplies the concrete sink (§13). */
export interface LogPort {
  trace(message: string, data?: unknown): void
  info(message: string, data?: unknown): void
  warn(message: string, data?: unknown): void
  fault(message: string, data?: unknown): void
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
  log?: LogPort
  limits: CompilerLimits & Readonly<{ outputWindow: number }>
}>

/** One configured language machine with a durable commit cursor. */
export class Machine {
  readonly memory: Memory
  readonly #model: Model
  readonly #modelName: string
  readonly #tools: Tools
  readonly #root: RootCell
  readonly #log: LogPort | undefined
  readonly #limits: MachineOptions["limits"]
  readonly #listeners = new Set<(head: Address) => void>()
  readonly #projectionListeners = new Set<() => void>()
  readonly #frames = new Map<string, FrameObservation>()
  #processor: Processor | undefined

  constructor(options: MachineOptions) {
    this.memory = options.memory
    this.#model = options.model
    this.#modelName = options.modelName ?? "model"
    this.#tools = options.tools
    this.#root = options.root
    this.#log = options.log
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
    this.#processor = new Processor({ memory: this.memory, model: this.#model, head, limits: this.#limits })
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

  /** Live fork roots widen an observer's aperture only. They are neither
   * Processor state nor durable continuation authority (§10–11, §13). */
  projection(): MachineProjection {
    const heads: Address[] = [this.#runningProcessor().snapshot()]
    const states = new Map<string, MachineFrameState["state"]>()
    const rank = (state: MachineFrameState["state"]): number => state === "current" ? 3 : state === "suspended" ? 2 : 1
    const admit = (frame: Address, state: MachineFrameState["state"]): void => {
      const prior = states.get(frame.value)
      if (prior === undefined || rank(state) > rank(prior)) states.set(frame.value, state)
    }
    for (const observation of this.#frames.values()) {
      const head = observation.value ?? observation.processor.snapshot()
      if (!heads.some((held) => held.equals(head))) heads.push(head)
      if (observation.state === "returned") {
        admit(observation.frame, "returned")
        continue
      }
      let cursor = observation.processor.registers.frame
      let leaf = true
      while (cursor !== undefined) {
        admit(cursor, observation.state === "current" && leaf ? "current" : "suspended")
        const block = this.memory.get(cursor)
        cursor = block?.body.kind === "output" ? block.body.frame : undefined
        leaf = false
      }
    }
    return {
      heads: Object.freeze(heads),
      frames: Object.freeze([...states].map(([frame, state]) => ({ frame: Address.parse(frame), state }))),
    }
  }

  subscribeProjection(listener: () => void): () => void {
    this.#projectionListeners.add(listener)
    return () => this.#projectionListeners.delete(listener)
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

  async run(maxSteps = 256, signal?: AbortSignal, run?: number): Promise<Readonly<{ head: Address; halted: boolean; steps: number }>> {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    const processor = this.#runningProcessor()
    let steps = 0
    this.#log?.info("run_started", this.#state({ maxSteps, ...(run === undefined ? {} : { run }) }))
    while (steps < maxSteps) {
      let result: StepResult
      this.#log?.trace("cycle_started", this.#state({ step: steps + 1, ...(run === undefined ? {} : { run }) }))
      try {
        result = await processor.step(signal)
      } catch (error) {
        if (signal?.aborted === true) this.#log?.info("cycle_interrupted", this.#state({ step: steps + 1, ...(run === undefined ? {} : { run }) }))
        this.#trap(processor, error, signal, run)
      }
      steps += 1
      this.#commit(result.head)
      this.#log?.trace("cycle_committed", this.#state({ step: steps, halted: result.halted, requests: result.requests?.length ?? 0, ...(run === undefined ? {} : { run }) }))
      if (result.requests !== undefined) {
        try {
          const settlement = await this.#settle(processor, result.requests, maxSteps, signal, run, steps)
          this.#commit(processor.snapshot())
          settlement.commit()
        } catch (error) {
          this.#trap(processor, error, signal, run)
        }
      }
      if (result.halted) {
        this.#log?.info("run_completed", this.#state({ steps, halted: true, ...(run === undefined ? {} : { run }) }))
        return { head: processor.snapshot(), halted: true, steps }
      }
    }
    const head = processor.exhaust(maxSteps)
    this.#commit(head)
    this.#log?.warn("run_exhausted", this.#state({ steps, maxSteps, ...(run === undefined ? {} : { run }) }))
    return { head, halted: processor.halted, steps }
  }

  /** A recorded request bundle is a finite fork followed by one deterministic
   * join. Outside tools and closed calls start together; Processor alone
   * commits their answers in the model's slot order. */
  async #settle(processor: Processor, requests: readonly ToolRequest[], maxSteps: number, signal?: AbortSignal, run?: number, step?: number): Promise<Settlement> {
    const completed: Answer[] = []
    const fields = { ...(step === undefined ? {} : { step }), tools: requests.map((request) => request.tool), ...(run === undefined ? {} : { run }) }
    const frame = processor.registers.frame
    const snapshot = (data: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
      const current = this.#stateOf(processor, data)
      return frame === undefined ? current : { ...current, frame: frame.value }
    }
    const started = snapshot(fields)
    this.#log?.info("tools_started", started)
    try {
      const answers = await Promise.all(requests.map(async (request): Promise<Answer> => {
        const answer = request.tool === "call"
          ? await this.#frame(processor, request, maxSteps, signal, run)
          : await this.#tools.answer(request, signal)
        completed.push(answer)
        return answer
      }))
      signal?.throwIfAborted()
      processor.join(requests, answers.map((answer) => answer.content))
      const prepared = snapshot(fields)
      this.#log?.trace("tools_prepared", prepared)
      let settled = false
      return {
        commit: () => {
          if (settled) return
          settled = true
          for (const answer of answers) answer.commit()
          this.#log?.info("tools_completed", prepared)
        },
        abandon: () => {
          if (settled) return
          settled = true
          for (const answer of answers) answer.abandon()
          this.#log?.info("tools_abandoned", prepared)
        },
      }
    } catch (error) {
      for (const answer of completed) answer.abandon()
      const message = signal?.aborted === true ? "tools_interrupted" : "tools_failed"
      const data = signal?.aborted === true
        ? fields
        : { ...fields, hint: error instanceof Error ? error.message : String(error) }
      if (signal?.aborted === true) this.#log?.info(message, { ...started, ...data })
      else this.#log?.fault(message, { ...started, ...data })
      throw error
    }
  }

  async #frame(parent: Processor, request: ToolRequest, maxSteps: number, signal?: AbortSignal, run?: number): Promise<Answer> {
    const { processor, frame } = parent.fork(request)
    const observation: FrameObservation = { frame, processor, state: "current" }
    this.#frames.set(frame.value, observation)
    this.#publishProjection()
    const settlements: Settlement[] = []
    let settled = false
    const answer = (value: Address): Answer => ({
      content: [{ kind: "json", value: { ok: true } }, { kind: "block", block: value }],
      commit: () => {
        if (settled) return
        settled = true
        for (const held of settlements) held.commit()
        this.#frames.delete(frame.value)
        this.#publishProjection()
      },
      abandon: () => {
        if (settled) return
        settled = true
        for (const held of settlements) held.abandon()
        this.#frames.delete(frame.value)
        this.#publishProjection()
      },
    })
    const returned = (value: Address): Answer => {
      observation.state = "returned"
      observation.value = value
      this.#publishProjection()
      return answer(value)
    }
    this.#log?.info("frame_started", { output: request.output.value, at: request.at, frame: frame.value, ...(run === undefined ? {} : { run }) })
    try {
      for (let steps = 0; steps < maxSteps; steps += 1) {
        const standing = processor.returned(frame)
        if (standing !== undefined) {
          this.#log?.info("frame_completed", { output: request.output.value, at: request.at, frame: frame.value, value: standing.value, steps, ...(run === undefined ? {} : { run }) })
          return returned(standing)
        }
        let result: StepResult
        try {
          result = await processor.step(signal)
          this.#publishProjection()
        } catch (error) {
          if (signal?.aborted === true) throw error
          processor.trap(error instanceof ProcessorFault ? error : new ProcessorFault("processor_failed", "the forked processor cycle failed", { cause: error }))
          const terminal = processor.snapshot()
          this.#log?.fault("frame_trapped", { output: request.output.value, at: request.at, frame: frame.value, value: terminal.value, steps: steps + 1, ...(run === undefined ? {} : { run }) })
          return returned(terminal)
        }
        if (result.requests !== undefined) {
          observation.state = result.requests.some((held) => held.tool === "call") ? "suspended" : "current"
          this.#publishProjection()
          settlements.push(await this.#settle(processor, result.requests, maxSteps, signal, run, steps + 1))
          observation.state = "current"
          this.#publishProjection()
        }
        const delivered = processor.returned(frame)
        if (delivered !== undefined) {
          this.#log?.info("frame_completed", { output: request.output.value, at: request.at, frame: frame.value, value: delivered.value, steps: steps + 1, ...(run === undefined ? {} : { run }) })
          return returned(delivered)
        }
      }
      const terminal = processor.exhaust(maxSteps)
      this.#log?.warn("frame_exhausted", { output: request.output.value, at: request.at, frame: frame.value, value: terminal.value, maxSteps, ...(run === undefined ? {} : { run }) })
      return returned(terminal)
    } catch (error) {
      for (const held of settlements) held.abandon()
      this.#frames.delete(frame.value)
      this.#publishProjection()
      if (signal?.aborted === true) this.#log?.info("frame_interrupted", { output: request.output.value, at: request.at, frame: frame.value, ...(run === undefined ? {} : { run }) })
      else this.#log?.fault("frame_failed", { output: request.output.value, at: request.at, frame: frame.value, hint: error instanceof Error ? error.message : String(error), ...(run === undefined ? {} : { run }) })
      throw error
    }
  }

  #trap(processor: Processor, error: unknown, signal?: AbortSignal, run?: number): never {
    if (signal?.aborted === true) throw error
    const fault = error instanceof ProcessorFault
      ? error
      : new ProcessorFault("processor_failed", "the processor cycle failed", { cause: error })
    this.#commit(processor.trap(fault))
    this.#log?.fault("run_trapped", this.#state({ code: fault.code, hint: fault.message, ...(run === undefined ? {} : { run }) }))
    throw fault
  }

  #state(fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    return this.#stateOf(this.#runningProcessor(), fields)
  }

  #stateOf(processor: Processor, fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const registers = processor.registers
    return {
      ...fields,
      head: registers.head.value,
      base: registers.base.value,
      ...(registers.frame === undefined ? {} : { frame: registers.frame.value }),
    }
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

  #publishProjection(): void {
    for (const listener of this.#projectionListeners) {
      try {
        listener()
      } catch {
        /* observers do not participate in scheduling */
      }
    }
  }

  #runningProcessor(): Processor {
    if (this.#processor === undefined) throw new Error("machine has not started")
    return this.#processor
  }

  #systemOf(namespace: Address): Address | undefined {
    const block = this.memory.get(namespace)
    if (block === undefined) throw new Error("namespace root does not stand")
    const system = Tree.from(block).get("system.md")
    if (system === undefined) return undefined
    if (this.memory.get(system)?.body.kind !== "data") throw new Error("namespace system.md does not name a text block")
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
    if (this.memory.get(systemAddress)?.body.kind !== "data") throw new Error("root system does not name a data block")
    if (expectedNamespace !== undefined && !namespaceAddress.equals(expectedNamespace)) throw new Error(`root system requires namespace ${namespaceAddress}, not ${expectedNamespace}`)
    const namespaceBlock = this.memory.get(namespaceAddress)
    if (namespaceBlock === undefined) throw new Error("root namespace does not stand")
    Tree.from(namespaceBlock)
    const toolBlock = this.memory.get(toolAddress)
    const stored = toolBlock?.content.find((part) => part.kind === "json" && codec.isRecord(part.value) && Array.isArray(part.value["tools"]))
    if (stored?.kind !== "json" || !codec.isRecord(stored.value)) throw new Error("root tool table is malformed")
    const tools = this.#tools.definitions as unknown as Json
    if (configured["model"] !== this.#modelName) throw new Error(`root system requires model ${String(configured["model"])}, not ${this.#modelName}`)
    if (codec.stringify(stored.value["tools"] ?? null) !== codec.stringify(tools)) throw new Error("connected tools differ from the root system")
  }
}
