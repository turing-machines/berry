import { Resolver } from "./resolver.ts"
import { Lineage } from "./lineage.ts"
import { CompletionView } from "./completion.ts"
import { Dispatcher, type DispatchDecoded, type InstructionOutcome } from "./dispatch.ts"
import { ProcessorFault } from "./fault.ts"
import { Loop } from "./loop.ts"
import type { CompilerLimits, Context, Registers } from "./compile.ts"
import { CompileFault, ContextCompiler, INSTRUCTIONS } from "./compile.ts"
import type { HeadPort, LogPort, ToolPort, ToolRequest } from "./port.ts"
import type { Model } from "../model/model.ts"
import { Address } from "../memory/address.ts"
import type { Block, Call, Completion, Content, Part, Provenance } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Sequence } from "../memory/sequence.ts"
import { Tree } from "../memory/tree.ts"

export { ProcessorFault } from "./fault.ts"
export type { ProcessorFaultCode } from "./fault.ts"

export type ProcessorOptions = Readonly<{
  memory: Memory
  model: Model
  tools: ToolPort
  head: HeadPort
  log?: LogPort
  limits: CompilerLimits & Readonly<{ outputWindow: number }>
}>

type StepOptions = Readonly<{
  signal?: AbortSignal
  observe?: boolean
  isCurrent?: () => boolean
}>

export type StepResult = Readonly<{
  head: Address
  halted: boolean
  requests?: readonly ToolRequest[]
}>

export type { HeadPort, LogPort, ToolAnswerPort, ToolPort, ToolRequest } from "./port.ts"

export type ProcessorFrameState = Readonly<{
  frame: Address
  state: "current" | "suspended" | "returned"
}>

export type ProcessorProjection = Readonly<{
  heads: readonly Address[]
  frames: readonly ProcessorFrameState[]
}>

export type RunResult = Readonly<{
  head: Address
  halted: boolean
  steps: number
}>

type StoredPart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Address | number }>
type StoredBlock = Readonly<{ content: readonly StoredPart[] }>
type ReadSelection = Readonly<{ from: Address; to: Address; offset?: number; limit?: number; warning?: string }>

/** The finite deterministic executor of one or more head-named computation
 * spaces through one Model port. */
export class Processor {
  readonly #memory: Memory
  readonly #graph: Graph
  readonly #model: Model
  readonly #head: HeadPort
  readonly #compiler: ContextCompiler
  readonly #dispatcher: Dispatcher
  readonly #loop: Loop
  #absorb: (() => void) | undefined
  readonly #outputWindow: number
  readonly #loadWindow: number
  readonly #json = new CanonicalCodec()
  readonly #listeners = new Set<(head: Address) => void>()
  #lifetime = new AbortController()
  #revive = false
  #primaryChildren: Map<string, Address[]> | undefined

  constructor(options: ProcessorOptions) {
    this.#memory = options.memory
    this.#graph = new Graph(options.memory)
    this.#model = options.model
    this.#head = options.head
    this.#compiler = new ContextCompiler(options.memory, this.#graph, options.limits)
    this.#outputWindow = options.limits.outputWindow
    this.#loadWindow = options.limits.zipper
    if (!Number.isSafeInteger(this.#outputWindow) || this.#outputWindow <= 0) throw new Error("outputWindow must be a positive integer")
    this.#dispatcher = new Dispatcher({
      semantics: {
        appendFault: (output, at, fault, registers, lead) => this.#appendFault(output, at, fault, registers, lead ?? output.address),
        appendResult: (output, at, lead, content, references) => this.#appendResult(output, at, lead, content, references ?? []),
        block: (address) => this.#block(address),
        builtin: (tool) => this.#builtin(tool),
        compile: (registers) => this.#compile(registers),
        decode: (completion, context) => this.#decode(completion, context),
        execute: (output, call, addresses) => this.#execute(output, call, addresses),
        halted: (registers) => this.#halted(registers),
        priorRegisters: (output) => this.#priorRegisters(output),
        returnFromFrame: (registers, value) => this.#returnFromFrame(registers, value),
        transported: (address) => this.#transported(address),
      },
    })
    this.#loop = new Loop({
      memory: options.memory,
      tools: options.tools,
      lifetime: () => this.#lifetime.signal,
      ...(options.log === undefined ? {} : { log: options.log }),
      transition: {
        absorb: () => this.#absorb?.(),
        commit: (head) => this.#commit(head),
        exhaustAt: (head, maxSteps) => this.#exhaustAt(head, maxSteps),
        fork: (request) => this.#fork(request),
        futureOf: (request) => Processor.#futureOf(request),
        haltedAt: (head) => this.#halted(this.#derive(head)),
        joinAt: (head, requests, answers) => this.#joinAt(head, requests, answers),
        // A head sufficiently names one computation space; registers are its
        // pure graph fold.
        registersAt: (head) => this.#derive(head),
        resumeAt: (frame) => this.#resumeAt(frame),
        returnedAt: (head, frame) => this.#returnedAt(head, frame),
        snapshot: () => this.#selectedHead(),
        stepAt: (head, stepOptions) => this.#stepAt(head, stepOptions),
        trapAt: (head, fault) => this.#trapAt(head, fault),
      },
    })
  }

  get started(): boolean {
    return this.#head.read() !== undefined
  }

  /** Select the first primary computation space. A standing selection is
   * restored from its durable head and cannot be replaced by startup. */
  start(head: Address): Registers {
    const standing = this.#head.read()
    if (standing !== undefined && !standing.equals(head)) throw new ProcessorFault("invalid_registers", "processor already has a selected head")
    const registers = this.#derive(head)
    if (standing === undefined) this.#commit(head)
    if (this.#lifetime.signal.aborted) this.#lifetime = new AbortController()
    // STAGE-2 ARMING: a starting head that names an open bundle was cut
    // mid-settle — arm the revival fold so children resume from their
    // recorded branches instead of re-deriving from zero. A clean head
    // keeps every fork free of the record scan.
    const block = this.#memory.get(registers.head)
    this.#revive = block?.body.kind === "output" && !this.#halted(registers)
    return registers
  }

  stop(): void {
    this.#lifetime.abort()
  }

  snapshot(): Address {
    return this.#selectedHead()
  }

  get registers(): Registers {
    return this.#derive(this.#selectedHead())
  }

  get halted(): boolean {
    return this.#halted(this.registers)
  }

  context(): Context {
    return this.#compile(this.registers)
  }

  subscribe(listener: (head: Address) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** The door's staged words are serviced at the instruction boundary: the
   * loop calls this before each top-level cycle's snapshot. One handler —
   * the one outside door. */
  absorb(door: () => void): void {
    if (this.#absorb !== undefined) throw new Error("the absorb door is already connected")
    this.#absorb = door
  }

  projection(): ProcessorProjection {
    return this.#loop.projection()
  }

  /** The scheduler's phase: inside a fork-join settle no model completion
   * is in flight — the door's supersession has no lawful target there. */
  get settling(): boolean {
    return this.#loop.settling
  }

  /** THE RETURN DOOR: a detached future's return leaves as one machine-side
   * word for the world door to record at a cycle boundary. */
  returns(door: (content: Content) => void): void {
    this.#loop.returns(door)
  }

  /** The one reading of "this call is a future": the recorded arguments
   * said so — the marker carries them verbatim, so revival reads the same
   * fact the dispatch did. */
  static #futureOf(request: Readonly<{ tool: string; args: Json }>): boolean {
    return request.tool === "call" && CanonicalCodec.isRecord(request.args) && request.args["future"] === true
  }

  /** STAGE-3 REVIVAL: the record owns a future's life. One fold over the
   * whole record finds every future marker; a marker without a recorded
   * frame-return resumes its drive, and a returned future whose word never
   * landed delivers it exactly once — the fold reads the record, never a
   * cursor. */
  reviveFutures(): void {
    const markers = new Map<string, Block>()
    const returns = new Map<string, Address>()
    const delivered = new Set<string>()
    for (const address of this.#memory.addresses()) {
      const block = this.#memory.get(address)
      if (block === undefined) continue
      if (block.body.kind === "output" && block.provenance === "processor" && Processor.#futureOf({ tool: block.body.completion.call?.tool ?? "", args: block.body.completion.call?.args ?? null })) {
        const marker = block.body.completion.content[0]
        if (marker?.kind === "json" && CanonicalCodec.isRecord(marker.value) && CanonicalCodec.isRecord(marker.value["fork"])) markers.set(block.address.value, block)
      }
      if (block.body.kind === "result") returns.set(block.body.call.value, block.address)
      if (block.body.kind === "input") {
        const part = block.content.find((held) => held.kind === "json" && CanonicalCodec.isRecord(held.value) && typeof held.value["frame"] === "string" && typeof held.value["returned"] === "string")
        if (part?.kind === "json" && CanonicalCodec.isRecord(part.value)) delivered.add(part.value["frame"] as string)
      }
    }
    for (const [value, marker] of markers) {
      const standing = returns.get(value)
      if (standing === undefined) {
        this.#revive = true
        this.#loop.revive(marker.address, 256)
        continue
      }
      if (delivered.has(value)) continue
      const returned = this.#returnedAt(standing, marker.address)
      if (returned !== undefined) this.#loop.deliverReturn(marker.address, returned)
    }
  }

  /** THE EVICTION SPEAKS: an explicit interrupt that tears a settling
   * bundle answers EVERY slot with an interrupted receipt, so the record
   * never shows an open bundle nobody serves (a machine once waited on
   * three ghost researchers whose deaths went unrecorded). Answers false
   * when the selected head names no open bundle. */
  abandonBundle(): boolean {
    const head = this.#head.read()
    if (head === undefined) return false
    const block = this.#memory.get(head)
    if (block === undefined || block.body.kind !== "output") return false
    if (this.#halted(this.#derive(head))) return false
    let calls: readonly Call[]
    try {
      calls = this.#decode(block.body.completion, this.#compile(this.#priorRegisters(block))).calls
    } catch {
      return false
    }
    if (calls.length === 0) return false
    let lead = block.address
    for (let at = 0; at < calls.length; at += 1) {
      lead = this.#appendResult(block, at, lead, [{
        kind: "json",
        value: { ok: false, error: { code: "interrupted", message: "the operator interrupted the machine before this slot completed; nothing of this slot committed — re-issue the call if the work is still wanted" } },
      }])
    }
    this.#commit(lead)
    return true
  }

  subscribeProjection(listener: () => void): () => void {
    return this.#loop.subscribe(listener)
  }

  input(content: Content, provenance: Provenance = "world"): Address {
    const registers = this.registers
    const address = this.#memory.append(BlockDraft.input(content, registers.tag, registers.head, provenance))
    this.#commit(address)
    return address
  }

  /** Adopt a fresh root declaration appended on the standing line — the
   * power-on reconciliation's one seam. The block derives as any
   * declaration does (the top frame IS the declaration), which validates
   * its stated window ground; committing it moves the selected head, and
   * every block after it computes under the new tag. */
  redeclare(tag: Address): Registers {
    if (!this.started) throw new ProcessorFault("invalid_registers", "no selected machine stands to redeclare")
    const registers = this.#derive(tag)
    this.#commit(tag)
    return registers
  }

  /** One selected-space cycle. The explicit head remains internal so callers
   * cannot split ownership of the primary cursor. */
  async step(signal?: AbortSignal): Promise<StepResult> {
    const lease = this.#lease(signal)
    const cycle = this.#selectedHead()
    const result = await this.#stepAt(cycle, { signal: lease, isCurrent: () => this.#selectedHead().equals(cycle) })
    lease.throwIfAborted()
    if (!this.#selectedHead().equals(cycle)) throw new DOMException("cycle superseded", "AbortError")
    this.#commit(result.head)
    return result
  }

  async run(maxSteps = 256, signal?: AbortSignal, run?: number): Promise<RunResult> {
    return this.#loop.run(maxSteps, this.#lease(signal), run)
  }

  #lease(signal?: AbortSignal): AbortSignal {
    return signal === undefined ? this.#lifetime.signal : AbortSignal.any([signal, this.#lifetime.signal])
  }

  #commit(head: Address): void {
    this.#head.write(head)
    for (const listener of this.#listeners) {
      try {
        listener(head)
      } catch {
        /* observers do not participate in commit */
      }
    }
  }

  #selectedHead(): Address {
    const head = this.#head.read()
    if (head === undefined) throw new Error("processor has not started")
    return head
  }

  /** FORK composes one closed call as an independent primary lineage. The
   * recorded parent output remains a typed edge, while the child's primary
   * parent is the caller state before the bundle; replay can therefore mint
   * the same branch without a hidden scheduler record. */
  #fork(request: ToolRequest): Address {
    if (request.tool !== "call") throw new ProcessorFault("invalid_registers", "fork requires a call request")
    const output = this.#block(request.output)
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "fork request is not an output Block")
    const context = this.#compile(this.#priorRegisters(output))
    const decoded = this.#decode(output.body.completion, context)
    const call = decoded.calls[request.at]
    if (call?.tool !== "call" || decoded.faults.has(request.at)) throw new ProcessorFault("invalid_registers", "fork request does not name a valid call slot")
    const prior = this.#priorRegisters(output)
    const frame = this.#memory.append(BlockDraft.output({
      stop: "halt",
      content: [{ kind: "json", value: { fork: { call: output.address.value, at: request.at } } }],
      call,
    }, prior, "processor", [output.address, ...this.#callReferences(call, decoded.addresses)]))
    return frame
  }

  /** STAGE-2 REVIVAL: the standing head of a frame's recorded branch — the
   * tip of the primary-parent chain of trace-bearing blocks rooted at the
   * fork marker. The record owns a frame's life: after a power cut a child
   * resumes where its lineage stands instead of re-deriving from zero, and
   * a child whose return already stands joins without a pass. Armed only
   * when the boot head named an open bundle; a fresh marker — and a
   * diverged pre-revival branch — answers itself. */
  #resumeAt(frame: Address): Address {
    if (!this.#revive) return frame
    const children = this.#primaryChildren ??= this.#scanPrimaryChildren()
    let tip = frame
    for (;;) {
      const next = children.get(tip.value) ?? []
      // a recorded return of THIS frame ends the walk: the join reads it
      // (the frame-return chains off the marker itself, beside the child's
      // first output — two primary children by law, not a divergence)
      const returned = next.find((held) => {
        const block = this.#memory.get(held)
        return block?.body.kind === "result" && block.body.call.equals(frame)
      })
      if (returned !== undefined) return returned
      if (next.length === 0) return tip
      if (next.length !== 1) return frame
      tip = next[0] as Address
    }
  }

  /** One fold over the whole record: primary-child edges of the
   * trace-bearing kinds (a data block's first reference is a value edge,
   * never a lineage step). Built once per boot, and only when revival is
   * armed — the fresh road never pays the scan. */
  #scanPrimaryChildren(): Map<string, Address[]> {
    const children = new Map<string, Address[]>()
    for (const address of this.#memory.addresses()) {
      const block = this.#memory.get(address)
      if (block === undefined) continue
      const kind = block.body.kind
      if (kind !== "output" && kind !== "result" && kind !== "input") continue
      const parent = this.#graph.parents(block.address)[0]
      if (parent === undefined) continue
      const held = children.get(parent.value)
      if (held === undefined) children.set(parent.value, [block.address])
      else held.push(block.address)
    }
    return children
  }

  /** JOIN reads the value returned through one fork frame. A terminal child
   * is itself a value; an ordinary return is the one typed value carried by
   * the frame's result pair. */
  #returnedAt(headAddress: Address, frame: Address): Address | undefined {
    const registers = this.#derive(headAddress)
    const head = this.#block(registers.head)
    if (head.body.kind === "result" && head.body.call.equals(frame) && this.#successful(head.body.content)) {
      const values = this.#valuesOf(head)
      if (values.length !== 1) throw new ProcessorFault("invalid_registers", "a closed call must return exactly one value")
      return values[0]
    }
    return this.#halted(registers) ? head.address : undefined
  }

  /** One instruction cycle contains exactly one accepted model completion. */
  async #stepAt(head: Address, options: StepOptions = {}): Promise<StepResult> {
    const registers = this.#derive(head)
    const standing = this.#dispatcher.settleRecordedOutput(registers)
    if (standing !== undefined) {
      return {
        head: standing.registers.head,
        halted: false,
        ...(standing.requests === undefined ? {} : { requests: standing.requests }),
      }
    }
    if (this.#halted(registers)) return { head: registers.head, halted: true }

    const cycle = registers
    const context = this.#compile(cycle)
    let completion: Completion
    try {
      completion = await this.#infer(context, options.observe ?? true, options.signal)
    } catch (error) {
      if (options.signal?.aborted === true || options.isCurrent?.() === false) throw new DOMException("cycle superseded", "AbortError")
      if (error instanceof ProcessorFault) throw error
      throw new ProcessorFault("infer_failed", "the model did not complete the cycle", { cause: error })
    }
    if (options.signal?.aborted === true || options.isCurrent?.() === false) throw new DOMException("cycle superseded", "AbortError")
    const addresses = Resolver.from(context.addresses)
    const recorded = this.#recordedCompletion(completion, addresses, cycle)
    const calls = new CompletionView(recorded).calls
    if (recorded.stop !== "halt" && calls.length > 0) {
      throw new ProcessorFault("parse_failure", "a terminal model completion cannot request an instruction")
    }
    if (this.#json.stringify(this.#completionJson(recorded)).length > this.#outputWindow) {
      throw new ProcessorFault("output_overflow", "the model completion exceeds the output window")
    }

    const references = Address.unique([
      ...addresses.references(recorded.content),
      ...calls.flatMap((call) => this.#callReferences(call, addresses)),
    ])
    const output = this.#memory.append(BlockDraft.output(recorded, cycle, "model", references))
    if (recorded.stop !== "halt") return { head: output, halted: true }
    const dispatched = this.#dispatcher.dispatch(this.#block(output), context, { ...cycle, head: output })
    return {
      head: dispatched.registers.head,
      halted: this.#halted(dispatched.registers),
      ...(dispatched.requests === undefined ? {} : { requests: dispatched.requests }),
    }
  }

  #joinAt(head: Address, requests: readonly ToolRequest[], answers: readonly Content[]): Address {
    const registers = this.#derive(head)
    const first = requests[0]
    if (first === undefined || requests.length !== answers.length) throw new ProcessorFault("invalid_registers", "tool answers do not match the recorded bundle")
    if (!registers.head.equals(first.output) || requests.some((request) => !request.output.equals(first.output))) {
      throw new ProcessorFault("invalid_registers", "tool answers do not match the current head")
    }
    const output = this.#block(first.output)
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "tool request is not an output Block")
    const context = this.#compile(this.#priorRegisters(output))
    const decoded = this.#decode(output.body.completion, context)
    const expected = decoded.calls.flatMap((call, at) => (this.#builtin(call.tool) && call.tool !== "call") || decoded.faults.has(at) ? [] : [{ output: output.address, at, tool: call.tool, args: call.args }])
    if (expected.length !== requests.length) throw new ProcessorFault("invalid_registers", "tool answers do not complete the recorded bundle")
    const bySlot = new Map<number, Content>()
    for (const [at, request] of requests.entries()) {
      const held = expected[at]
      if (held === undefined || request.at !== held.at || request.tool !== held.tool || bySlot.has(request.at)) {
        throw new ProcessorFault("invalid_registers", "tool answer does not match its recorded slot")
      }
      bySlot.set(request.at, answers[at] as Content)
    }
    return this.#dispatcher.completeCalls(output, decoded, bySlot).head
  }

  #exhaustAt(headAddress: Address, maxSteps: number): Address {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    const registers = this.#derive(headAddress)
    if (this.#halted(registers)) return registers.head
    const draft = BlockDraft.output(
      { stop: "watchdog", content: [{ kind: "json", value: { error: "watchdog", maxSteps } }] },
      registers,
      "processor",
    )
    return this.#memory.append(draft)
  }

  #trapAt(headAddress: Address, fault: ProcessorFault): Address {
    const registers = this.#derive(headAddress)
    if (this.#halted(registers)) return registers.head
    const content: Content = [{ kind: "json", value: { ok: false, error: { code: fault.code, message: fault.message } } }]
    return this.#memory.append(BlockDraft.output({ stop: "trap", content }, registers, "processor"))
  }

  #compile(registers: Registers): Context {
    try {
      return this.#compiler.compile(registers)
    } catch (error) {
      if (error instanceof CompileFault) throw new ProcessorFault(error.code, error.message, { cause: error })
      throw error
    }
  }

  async #infer(context: Context, observe: boolean, signal?: AbortSignal): Promise<Completion> {
    if (signal === undefined) return this.#model.complete(context, undefined, observe)
    if (signal.aborted) throw new DOMException("cycle superseded", "AbortError")
    let rejectAbort: ((reason: DOMException) => void) | undefined
    const interrupted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
    const abort = (): void => rejectAbort?.(new DOMException("cycle superseded", "AbortError"))
    signal.addEventListener("abort", abort, { once: true })
    try {
      return await Promise.race([this.#model.complete(context, signal, observe), interrupted])
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }

  #decode(completion: Completion, context: Context): DispatchDecoded {
    if (completion.call !== undefined && completion.calls !== undefined) throw new ProcessorFault("parse_failure", "completion has two call notations")
    if (completion.stop !== "halt") throw new ProcessorFault("parse_failure", `model stop ${completion.stop} is not an instruction boundary`)
    const calls = new CompletionView(completion).calls
    const permitted = new Set(context.tools.map((tool) => tool.name))
    const addresses = Resolver.from(context.addresses)
    const faults = new Map<number, ProcessorFault>()
    for (const [at, call] of calls.entries()) {
      try {
        if (!permitted.has(call.tool)) throw new ProcessorFault("unknown_tool", `tool ${call.tool} is not in the instruction set`)
        if (!CanonicalCodec.isRecord(call.args)) throw new ProcessorFault("parse_failure", `${call.tool} arguments must be an object`)
        this.#validateCall(call, addresses)
      } catch (error) {
        faults.set(at, this.#fault(error))
      }
    }
    return { calls, addresses, faults }
  }

  #validateCall(call: Call, addresses: Resolver): void {
    const args = call.args as { readonly [key: string]: Json }
    if (call.tool !== "store") {
      try {
        if (this.#builtin(call.tool)) addresses.assertVisibleReferences(call.args)
        else addresses.argumentReferences(call.args)
      } catch (error) {
        throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "an argument names an invisible address", { cause: error })
      }
    }
    const keys = Object.keys(args)
    const exact = (allowed: readonly string[]): void => {
      // the refusal names the foreign key and the whole lawful set — a
      // bare "unknown argument" once taught a live model nothing and it
      // fell back to shell detours instead of correcting the operand
      const foreign = keys.find((key) => !allowed.includes(key))
      if (foreign !== undefined) throw new ProcessorFault("parse_failure", `${call.tool} does not take "${foreign}" — its arguments are exactly ${allowed.join(", ")}`)
    }
    switch (call.tool) {
      case "load":
        exact(["from", "to", "offset", "limit"])
        this.#readSelections(args, addresses)
        break
      case "store":
        exact(["blocks"])
        this.#storedBlocks(args["blocks"], addresses)
        break
      case "set_base":
        exact(["address"])
        this.#operand(addresses, args["address"])
        break
      case "call":
        exact(["system", "base", "argument", "future"])
        if (args["future"] !== undefined && typeof args["future"] !== "boolean") throw new ProcessorFault("parse_failure", "call future must be boolean")
        this.#operand(addresses, args["system"])
        if (args["base"] !== "head" && args["base"] !== "base") this.#operand(addresses, args["base"])
        break
      default:
        break // an outside tool owns its request schema at the I/O boundary
    }
  }

  #execute(output: Block, call: Call, addresses: Resolver): InstructionOutcome {
    if (output.body.kind !== "output" || !CanonicalCodec.isRecord(call.args)) throw new ProcessorFault("parse_failure", "invalid instruction Block")
    const args = call.args
    switch (call.tool) {
      case "store": {
        const blocks = this.#storedBlocks(args["blocks"], addresses)
        const values: Address[] = []
        for (const block of blocks) {
          const content: Part[] = block.content.map((part): Part => {
            if (part.kind !== "block") return part
            if (typeof part.block !== "number") return { kind: "block", block: part.block }
            const address = values[part.block]
            if (address === undefined) throw new ProcessorFault("parse_failure", `store block index ${part.block} is not earlier`)
            return { kind: "block", block: address }
          })
          values.push(this.#memory.append(BlockDraft.data(content)))
        }
        const roots = this.#graph.tips(values)
        return {
          content: [
            { kind: "json", value: { ok: true } },
            ...roots.map((block) => ({ kind: "block" as const, block })),
          ],
        }
      }
      case "load": {
        const content: Part[] = []
        for (const [at, selection] of this.#readSelections(args, addresses).entries()) content.push(...this.#read(selection, at, output))
        return { content }
      }
      case "set_base": {
        const target = this.#operand(addresses, args["address"])
        const base = this.#project(this.#priorRegisters(output).head, target)
        return {
          content: [{ kind: "json", value: { ok: true } }, { kind: "block", block: target }],
          base,
          references: [target],
        }
      }
      default:
        throw new ProcessorFault("unknown_tool", `tool ${call.tool} has no instruction semantics`)
    }
  }

  #returnFromFrame(registers: Registers, value: Address): Registers {
    const frameHash = registers.frame
    if (frameHash === undefined) return registers
    const frame = this.#block(frameHash)
    if (frame.body.kind !== "output") throw new ProcessorFault("invalid_registers", "frame is not an output Block")
    const content: Content = [{ kind: "json", value: { ok: true } }, { kind: "block", block: value }]
    const head = this.#memory.append(BlockDraft.result(frame.address, frame.body.tag, content))
    return {
      head,
      base: frame.body.base,
      tag: frame.body.tag,
      ...(frame.body.frame === undefined ? {} : { frame: frame.body.frame }),
    }
  }

  #appendResult(output: Block, at: number, lead: Address, content: Content, references: readonly Address[] = []): Address {
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "result call is not an output Block")
    return this.#memory.append(BlockDraft.result(output.address, output.body.tag, content, { at, lead }, references))
  }

  #appendFault(output: Block, at: number, fault: ProcessorFault, registers: Registers, lead = output.address): Registers {
    const content: Content = [{ kind: "json", value: { ok: false, error: { code: fault.code, message: fault.message } } }]
    const head = this.#appendResult(output, at, lead, content)
    return { ...registers, head }
  }

  #derive(head: Address): Registers {
    const lineage = this.#lineage(head)
    const inputs = lineage.suffix((block) => block.body.kind === "input")
    const block = lineage.blocks[lineage.blocks.length - inputs.length - 1]
    if (block === undefined) throw new ProcessorFault("invalid_registers", "an input has no preceding configuration")

    let registers: Registers
    if (block.body.kind === "output") {
      const prior = this.#priorRegisters(block)
      const call = this.#forkedCall(block)
      if (call === undefined) registers = { ...prior, head: block.address }
      else {
        const base = this.#recordedCallBase(block, call)
        registers = { head: block.address, base, tag: block.body.tag, frame: block.address }
      }
    } else if (block.body.kind === "result") {
      registers = this.#registersOfResult(block)
    } else {
      registers = { head: block.address, base: this.#declaredBase(block) ?? block.address, tag: block.address }
    }

    for (const input of inputs) {
      if (input.body.kind !== "input" || !input.body.tag.equals(registers.tag)) throw new ProcessorFault("invalid_registers", "input tag differs from the computation tag")
      registers = { ...registers, head: input.address }
    }
    return registers
  }

  /** A declaration may state its own window ground: an optional `base`
   * field naming a typed parent. A redeclaration on a standing line
   * grounds its window where the prior registers stood, so the visible
   * record survives the new tag; birth states none and opens an empty
   * window — the two are one shape. */
  #declaredBase(block: Block): Address | undefined {
    const value = block.content.find((part) => part.kind === "json")
    if (value?.kind !== "json" || !CanonicalCodec.isRecord(value.value)) return undefined
    const spoken = value.value["base"]
    if (spoken === undefined) return undefined
    if (typeof spoken !== "string") throw new ProcessorFault("invalid_registers", "declared base is not an address")
    let address: Address
    try {
      address = Address.parse(spoken)
    } catch {
      throw new ProcessorFault("invalid_registers", "declared base is not an address")
    }
    if (!block.parents.some((parent) => parent.equals(address))) throw new ProcessorFault("invalid_registers", "declared base is not a typed edge")
    return address
  }

  #registersOfResult(result: Block): Registers {
    if (result.body.kind !== "result") throw new ProcessorFault("invalid_registers", "Block is not a result")
    const callBlock = this.#block(result.body.call)
    if (callBlock.body.kind !== "output") throw new ProcessorFault("invalid_registers", "result does not answer an output")
    const calls = new CompletionView(callBlock.body.completion).calls
    const at = result.body.at ?? 0
    const call = calls[at]
    if (call?.tool === "call" && this.#successful(result.body.content)) {
      return {
        head: result.address,
        base: callBlock.body.base,
        tag: result.body.tag,
        ...(callBlock.body.frame === undefined ? {} : { frame: callBlock.body.frame }),
      }
    }

    let base = callBlock.body.base
    const results = this.#bundleResults(result, callBlock.address)
    for (const pair of results) {
      if (pair.body.kind !== "result" || !this.#successful(pair.body.content)) continue
      const instruction = calls[pair.body.at ?? 0]
      if (instruction?.tool !== "set_base" || !CanonicalCodec.isRecord(instruction.args)) continue
      const target = Resolver.recorded(instruction.args["address"], this.#graph.parents(callBlock.address))
      if (target === undefined) throw new ProcessorFault("invalid_registers", "set_base target is not recorded as a typed parent")
      base = this.#project(this.#priorRegisters(callBlock).head, target)
    }
    return {
      head: result.address,
      base,
      tag: result.body.tag,
      ...(callBlock.body.frame === undefined ? {} : { frame: callBlock.body.frame }),
    }
  }

  #bundleResults(tip: Block, call: Address): readonly Block[] {
    return this.#lineage(tip.address).suffix((block) => block.body.kind === "result" && block.body.call.equals(call))
  }

  #recordedCallBase(block: Block, call: Call): Address {
    if (block.body.kind !== "output" || !CanonicalCodec.isRecord(call.args)) throw new ProcessorFault("invalid_registers", "invalid call frame")
    const operand = call.args["base"]
    if (operand === "head") return block.address
    if (operand === "base") return block.body.base
    const target = Resolver.recorded(operand, this.#graph.parents(block.address))
    if (target === undefined) throw new ProcessorFault("invalid_registers", "call base is not recorded as a typed parent")
    return this.#project(block.address, target)
  }

  /** Only a processor-minted FORK marker opens a frame. A model's scalar
   * call is an ordinary bundle and remains on the caller lineage until JOIN. */
  #forkedCall(block: Block): Call | undefined {
    if (block.provenance !== "processor" || block.body.kind !== "output") return undefined
    const completion = block.body.completion
    if (completion.stop !== "halt" || completion.call?.tool !== "call" || completion.calls !== undefined || completion.reasoning !== undefined || completion.content.length !== 1) return undefined
    const part = completion.content[0]
    if (part?.kind !== "json" || !CanonicalCodec.isRecord(part.value)) return undefined
    const fork = part.value["fork"]
    if (!CanonicalCodec.isRecord(fork) || typeof fork["call"] !== "string" || !Number.isSafeInteger(fork["at"]) || (fork["at"] as number) < 0) return undefined
    let callerAddress: Address
    try {
      callerAddress = Address.parse(fork["call"])
    } catch {
      return undefined
    }
    const parents = this.#graph.parents(block.address)
    if (!parents.some((parent) => parent.equals(callerAddress))) return undefined
    const caller = this.#memory.get(callerAddress)
    if (caller?.body.kind !== "output") return undefined
    try {
      const decoded = this.#decode(caller.body.completion, this.#compile(this.#priorRegisters(caller)))
      const call = decoded.calls[fork["at"] as number]
      if (call?.tool !== "call" || decoded.faults.has(fork["at"] as number)) return undefined
      if (this.#json.stringify(call.args) !== this.#json.stringify(completion.call.args)) return undefined
      const prior = this.#priorRegisters(caller)
      if (!block.body.tag.equals(prior.tag) || !block.body.base.equals(prior.base)) return undefined
      if ((block.body.frame === undefined) !== (prior.frame === undefined) || (block.body.frame !== undefined && !block.body.frame.equals(prior.frame as Address))) return undefined
      const expected = Address.unique([
        prior.head,
        caller.address,
        ...this.#callReferences(call, decoded.addresses),
        prior.tag,
        prior.base,
        ...(prior.frame === undefined ? [] : [prior.frame]),
      ])
      if (!Address.same(expected, parents)) return undefined
      return completion.call
    } catch {
      return undefined
    }
  }

  #successful(content: Content): boolean {
    const part = content.find((held) => held.kind === "json")
    return part?.kind === "json" && CanonicalCodec.isRecord(part.value) && part.value["ok"] === true
  }

  #priorRegisters(output: Block): Registers {
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "Block is not an output")
    const head = this.#graph.parents(output.address)[0]
    if (head === undefined) throw new ProcessorFault("invalid_registers", "output has no preceding head")
    return {
      head,
      base: output.body.base,
      tag: output.body.tag,
      ...(output.body.frame === undefined ? {} : { frame: output.body.frame }),
    }
  }

  #halted(registers: Registers): boolean {
    const block = this.#block(registers.head)
    if (block.body.kind !== "output") return false
    if (block.body.completion.stop !== "halt") return true
    return new CompletionView(block.body.completion).calls.length === 0 && registers.frame === undefined
  }

  #lineage(head: Address): Lineage {
    try {
      return new Lineage(this.#memory, this.#graph, head)
    } catch (error) {
      throw new ProcessorFault("invalid_registers", error instanceof Error ? error.message : "the lineage is invalid", { cause: error })
    }
  }

  #project(head: Address, address: Address): Address {
    const projected = this.#lineage(head).project(address)
    if (projected === undefined) throw new ProcessorFault("address_not_found", "address has no landing on the current lineage")
    return projected
  }

  #readable(block: Block): string {
    switch (block.body.kind) {
      case "input":
      case "data":
      case "result":
        return this.#json.stringify(this.#contentJson(block.body.content))
      case "output":
        return this.#json.stringify(this.#completionJson(block.body.completion))
      case "bytes":
        return Payload.textual(block.body.mediaType)
          ? new TextDecoder("utf-8", { fatal: false }).decode(Payload.open(this.#memory, block.address).bytes())
          : this.#json.stringify({ mediaType: block.body.mediaType, size: block.body.size })
    }
  }

  #contentJson(content: Content): Json {
    return content.map((part) => part.kind === "block" ? { kind: "block", block: part.block.value } : part as unknown as Json)
  }

  #completionJson(completion: Completion): Json {
    return {
      stop: completion.stop,
      content: this.#contentJson(completion.content),
      ...(completion.call === undefined ? {} : { call: completion.call as unknown as Json }),
      ...(completion.calls === undefined ? {} : { calls: completion.calls as unknown as Json }),
    }
  }

  #recordedCompletion(completion: Completion, resolver: Resolver, registers: Registers): Completion {
    const relocate = (call: Call): Call => {
      if (!CanonicalCodec.isRecord(call.args)) return call
      const args: Record<string, Json> = { ...call.args }
      const resolve = (value: string): Address | undefined => {
        if (value === "head") return registers.head
        if (value === "base") return registers.base
        if (value === "tag") return registers.tag
        if (value === "frame") return registers.frame
        return resolver.resolve(value)
      }
      const operand = (name: string): void => {
        const value = args[name]
        if (typeof value !== "string") return
        const address = resolve(value)
        if (address !== undefined) args[name] = resolver.addressOf(address)
      }
      switch (call.tool) {
        case "load": {
          if (args["to"] === "") delete args["to"]
          const from = args["from"]
          const relocateFrom = (value: Json): Json => {
            if (typeof value === "string") {
              const address = resolve(value)
              if (address !== undefined) {
                const source = args["offset"] === undefined && args["limit"] === undefined ? address : this.#pageSource(address)
                return resolver.addressOf(source)
              }
            }
            const selection = this.#readSelectionObject(value)
            if (selection === undefined) return value
            const operand = selection["address"]
            const address = typeof operand === "string" ? resolve(operand) : undefined
            if (address === undefined) return value
            const source = selection["offset"] === undefined && selection["limit"] === undefined ? address : this.#pageSource(address)
            const recorded: Json = { ...selection, address: resolver.addressOf(source) }
            return typeof value === "string" ? this.#json.stringify(recorded) : recorded
          }
          if (Array.isArray(from)) {
            const relocated = from.map(relocateFrom)
            const recorded = relocated.filter((value, at) => {
              const spelling = this.#json.stringify(value)
              return relocated.findIndex((held) => this.#json.stringify(held) === spelling) === at
            })
            args["from"] = recorded.length === 1 && (args["to"] !== undefined || args["offset"] !== undefined || args["limit"] !== undefined)
              ? recorded[0] as Json
              : recorded
          } else if (typeof from === "string" || CanonicalCodec.isRecord(from)) {
            const value = relocateFrom(from)
            const selection = this.#readSelectionObject(value)
            args["from"] = selection === undefined && args["to"] === undefined && args["offset"] === undefined && args["limit"] === undefined ? [value] : value
          }
          operand("to")
          break
        }
        case "store": {
          const source = args["blocks"]
          const blocks = Array.isArray(source) ? source : CanonicalCodec.isRecord(source) ? [source] : undefined
          if (blocks === undefined) break
          const drafts: Json[] = []
          for (const block of blocks) {
            const prior = drafts[drafts.length - 1]
            if (CanonicalCodec.isRecord(block) && Object.hasOwn(block, "kind") && CanonicalCodec.isRecord(prior) && Array.isArray(prior["content"])) {
              drafts[drafts.length - 1] = { ...prior, content: [...prior["content"], block] }
              continue
            }
            if (!CanonicalCodec.isRecord(block)) {
              drafts.push(block)
              continue
            }
            const sourceContent = block["content"]
            const content = Array.isArray(sourceContent) ? sourceContent : CanonicalCodec.isRecord(sourceContent) ? [sourceContent] : undefined
            drafts.push(content === undefined ? block : { ...block, content })
          }
          args["blocks"] = drafts.map((block, at): Json => {
            if (!CanonicalCodec.isRecord(block)) return block
            const sourceContent = block["content"]
            if (!Array.isArray(sourceContent)) return block
            const content = sourceContent
            const recorded = content.map((part): Json => {
              if (!CanonicalCodec.isRecord(part) || part["kind"] !== "block") return part
              const operand = part["block"]
              if (typeof operand === "number") {
                if (Number.isSafeInteger(operand) && operand >= 0 && operand < at) return part
                const address = Number.isSafeInteger(operand) && operand >= 0 ? resolve(String(operand)) : undefined
                return address === undefined ? part : { ...part, block: resolver.addressOf(address) }
              }
              if (typeof operand !== "string") return part
              const address = resolve(operand)
              if (address !== undefined) return { ...part, block: resolver.addressOf(address) }
              const index = /^(?:0|[1-9][0-9]*)$/.test(operand) ? Number(operand) : undefined
              return index !== undefined && Number.isSafeInteger(index) && index < at ? { ...part, block: index } : part
            })
            return { ...block, content: this.#canonicalTree(Processor.#unwrapManifest(recorded)) }
          })
          break
        }
        case "set_base":
          operand("address")
          break
        case "call":
          operand("system")
          if (args["base"] !== "head" && args["base"] !== "base") operand("base")
          break
        default:
          break
      }
      return { tool: call.tool, args }
    }
    return {
      stop: completion.stop,
      content: completion.content,
      ...(completion.call === undefined ? {} : { call: relocate(completion.call) }),
      ...(completion.calls === undefined ? {} : { calls: completion.calls.map(relocate) }),
      // the provider's reasoning record rides the completion untouched; it is
      // not words, so #completionJson never counts it against the output window
      ...(completion.reasoning === undefined ? {} : { reasoning: completion.reasoning }),
    }
  }

  /** The priors' residue at the tree manifest: the taught wrapper spelling
   * {"tree": {"<key>": ["label", ...]}} resolves to the lawful
   * {"tree": ["label", ...]} at recording, the way content wrappers do —
   * a live model lost a pass to the refusal before retrying flat. */
  static #unwrapManifest(content: readonly Json[]): readonly Json[] {
    const manifest = content[0]
    if (!CanonicalCodec.isRecord(manifest) || manifest["kind"] !== "json" || !CanonicalCodec.isRecord(manifest["value"])) return content
    const value = manifest["value"]
    const wrapped = value["tree"]
    if (!CanonicalCodec.isRecord(wrapped)) return content
    const keys = Object.keys(wrapped)
    const labels = keys.length === 1 ? wrapped[keys[0] as string] : undefined
    if (!Array.isArray(labels) || !labels.every((label) => typeof label === "string")) return content
    return [{ ...manifest, value: { ...value, tree: labels } }, ...content.slice(1)]
  }

  #canonicalTree(content: readonly Json[]): readonly Json[] {
    let declaration: ReturnType<typeof Tree.declaration>
    try {
      declaration = Tree.declaration(content)
    } catch {
      return content
    }
    if (declaration === undefined || declaration.order.every((position, at) => position === at)) return content
    const manifest = content[0]
    if (!CanonicalCodec.isRecord(manifest)) return content
    return [
      { ...manifest, value: { tree: declaration.order.map((position) => declaration.labels[position] as string) } },
      ...declaration.order.map((position) => content[position + 1] as Json),
    ]
  }

  #storedBlocks(value: unknown, addresses: Resolver): readonly StoredBlock[] {
    if (!Array.isArray(value) || value.length === 0) throw new ProcessorFault("parse_failure", "store blocks must be a non-empty array")
    const drafts = value.map((held, at): StoredBlock => {
      if (!CanonicalCodec.isRecord(held) || Object.keys(held).length !== 1 || !Array.isArray(held["content"])) {
        const message = at === 0 && CanonicalCodec.isRecord(held) && Object.hasOwn(held, "kind")
          ? "store blocks[0] is a content part without a preceding draft; put it inside one draft's content"
          : `store blocks[${at}] must be exactly { content: [...] }`
        throw new ProcessorFault("parse_failure", message)
      }
      const content = held["content"].map((part): StoredPart => {
        if (!CanonicalCodec.isRecord(part) || typeof part["kind"] !== "string") {
          throw new ProcessorFault("parse_failure", "each store content part must be text, json, or block directly inside the draft's content array; content/item wrappers are not parts")
        }
        const keys = Object.keys(part)
        const exact = (expected: readonly string[]): boolean => keys.length === expected.length && keys.every((key) => expected.includes(key))
        switch (part["kind"]) {
          case "text":
            if (!exact(["kind", "text"]) || typeof part["text"] !== "string") throw new ProcessorFault("parse_failure", "store text part is invalid")
            return { kind: "text", text: part["text"] }
          case "json":
            if (!exact(["kind", "value"]) || part["value"] === undefined) throw new ProcessorFault("parse_failure", "store json part is invalid")
            return { kind: "json", value: part["value"] }
          case "block":
            if (!exact(["kind", "block"])) throw new ProcessorFault("parse_failure", "store block part is invalid")
            if (Number.isSafeInteger(part["block"]) && (part["block"] as number) >= 0 && (part["block"] as number) < at) {
              return { kind: "block", block: part["block"] as number }
            }
            if (typeof part["block"] === "number" && Number.isSafeInteger(part["block"]) && (part["block"] as number) >= 0) {
              if (addresses.resolve(String(part["block"])) === undefined) {
                throw new ProcessorFault("parse_failure", `store block index ${String(part["block"])} is local to this call and must name an earlier draft; a collapsed numeric address must be visible`)
              }
              return { kind: "block", block: this.#valueOperand(addresses, String(part["block"])) }
            }
            if (typeof part["block"] !== "string") {
              throw new ProcessorFault("parse_failure", `store block index ${String(part["block"])} is local to this call and must name an earlier draft; use a visible address string for a Block from an earlier call`)
            }
            return { kind: "block", block: this.#valueOperand(addresses, part["block"]) }
          default:
            throw new ProcessorFault("parse_failure", `store content kind ${part["kind"]} is invalid`)
        }
      })
      return { content }
    })
    // Arrangements assert only after EVERY draft's shape holds: a malformed
    // later part must teach its own repair — a manifest arity fault once
    // masked a mangled trailing part and the model learned "trees are
    // broken" instead of the part's lawful spelling.
    for (const draft of drafts) {
      try {
        Tree.assertDeclaration(draft.content)
        Sequence.assertDeclaration(draft.content)
      } catch (error) {
        throw new ProcessorFault("parse_failure", error instanceof Error ? error.message : "arrangement declaration is invalid", { cause: error })
      }
    }
    return drafts
  }

  #readSelectionObject(value: unknown): Readonly<{ [key: string]: Json }> | undefined {
    if (CanonicalCodec.isRecord(value) && Object.hasOwn(value, "address")) return value
    if (typeof value !== "string" || !value.trimStart().startsWith("{")) return undefined
    try {
      const decoded = JSON.parse(value) as Json
      return CanonicalCodec.isRecord(decoded) && Object.hasOwn(decoded, "address") ? decoded : undefined
    } catch {
      return undefined
    }
  }

  #readPoint(value: unknown, addresses: Resolver): Readonly<{ from: Address; offset?: number; limit?: number; warning?: string }> {
    if (typeof value === "string") {
      const exact = addresses.resolve(value)
      if (exact !== undefined) return { from: exact }
    }
    const selection = this.#readSelectionObject(value)
    if (selection === undefined) return { from: this.#operand(addresses, value) }
    const keys = Object.keys(selection)
    if (keys.some((key) => !["address", "offset", "limit"].includes(key))) {
      throw new ProcessorFault("parse_failure", "a load selection has an unknown argument")
    }
    const from = this.#operand(addresses, selection["address"])
    const { offset, limit } = Processor.#pageBounds(selection["offset"], selection["limit"])
    const preferred: Json = {
      from: offset === undefined && limit === undefined ? [addresses.addressOf(from)] : addresses.addressOf(from),
      ...(offset === undefined ? {} : { offset }),
      ...(limit === undefined ? {} : { limit }),
    }
    return {
      from,
      ...(offset === undefined ? {} : { offset }),
      ...(limit === undefined ? {} : { limit }),
      warning: `load selection normalized; use ${this.#json.stringify(preferred)}`,
    }
  }

  /** The one spelling of load's page bounds: offset non-negative, limit positive. */
  static #pageBounds(offset: Json | undefined, limit: Json | undefined): Readonly<{ offset?: number; limit?: number }> {
    if (offset !== undefined && (!Number.isSafeInteger(offset) || (offset as number) < 0)) {
      throw new ProcessorFault("parse_failure", "load offset must be a non-negative integer")
    }
    if (limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) <= 0)) {
      throw new ProcessorFault("parse_failure", "load limit must be a positive integer")
    }
    return { ...(offset === undefined ? {} : { offset: offset as number }), ...(limit === undefined ? {} : { limit: limit as number }) }
  }

  #readSelections(args: Readonly<{ [key: string]: Json }>, addresses: Resolver): readonly ReadSelection[] {
    const source = args["from"]
    const to = args["to"] === "" ? undefined : args["to"]
    if (to !== undefined && (args["offset"] !== undefined || args["limit"] !== undefined)) throw new ProcessorFault("parse_failure", "load to is exclusive with offset and limit")
    const { offset: topOffset, limit: topLimit } = Processor.#pageBounds(args["offset"], args["limit"])
    if (Array.isArray(source)) {
      if (source.length === 0) throw new ProcessorFault("parse_failure", "load from must not be empty")
      const points: Array<Readonly<{ from: Address; offset?: number; limit?: number; warning?: string }>> = []
      for (const held of source) {
        const parsed = this.#readPoint(held, addresses)
        if ((parsed.offset !== undefined || parsed.limit !== undefined) && (to !== undefined || topOffset !== undefined || topLimit !== undefined)) {
          throw new ProcessorFault("parse_failure", "a structured load selection cannot be combined with top-level to, offset, or limit")
        }
        const selectedLimit = parsed.limit ?? topLimit
        const selectedOffset = parsed.offset ?? (selectedLimit === undefined ? topOffset : topOffset ?? 0)
        const point = selectedOffset === undefined ? parsed.from : this.#pageSource(parsed.from)
        const selected = {
          from: point,
          ...(selectedOffset === undefined ? {} : { offset: selectedOffset }),
          ...(selectedLimit === undefined ? {} : { limit: selectedLimit }),
          ...(parsed.warning === undefined ? {} : { warning: parsed.warning }),
        }
        if (!points.some((held) => held.from.equals(selected.from) && held.offset === selected.offset && held.limit === selected.limit)) points.push(selected)
      }
      if (to !== undefined) {
        if (points.length !== 1) throw new ProcessorFault("parse_failure", "load to requires point cardinality")
        const point = points[0] as (typeof points)[number]
        return [{ from: point.from, to: this.#operand(addresses, to), ...(point.warning === undefined ? {} : { warning: point.warning }) }]
      }
      return points.map((point): ReadSelection => ({ ...point, to: point.from }))
    }
    const parsed = this.#readPoint(source, addresses)
    if ((parsed.offset !== undefined || parsed.limit !== undefined) && (to !== undefined || topOffset !== undefined || topLimit !== undefined)) {
      throw new ProcessorFault("parse_failure", "a structured load selection cannot be combined with top-level to, offset, or limit")
    }
    if (to === undefined && topOffset === undefined && topLimit === undefined && parsed.offset === undefined && parsed.limit === undefined && parsed.warning === undefined) {
      throw new ProcessorFault("parse_failure", "point load must record from as a vector")
    }
    const selectedLimit = parsed.limit ?? topLimit
    const selectedOffset = parsed.offset ?? (selectedLimit === undefined ? topOffset : topOffset ?? 0)
    const from = selectedOffset === undefined ? parsed.from : this.#pageSource(parsed.from)
    const end = to === undefined ? from : this.#operand(addresses, to)
    return [{
      from,
      to: end,
      ...(selectedOffset === undefined ? {} : { offset: selectedOffset }),
      ...(selectedLimit === undefined ? {} : { limit: selectedLimit }),
      ...(parsed.warning === undefined ? {} : { warning: parsed.warning }),
    }]
  }

  #read(selection: ReadSelection, at: number, output: Block): Content {
    const { from, to } = selection
    if (from.equals(to)) {
      const block = this.#block(from)
      if (block.body.kind === "bytes" && selection.offset !== undefined && !Payload.textual(block.body.mediaType)) {
        throw new ProcessorFault("parse_failure", "load offset requires a text payload")
      }
      if (selection.offset !== undefined || (block.body.kind === "bytes" && Payload.textual(block.body.mediaType))) {
        const offset = selection.offset ?? 0
        const text = this.#readable(block)
        const window = Math.min(selection.limit ?? this.#loadWindow, this.#loadWindow)
        const end = Math.min(text.length, offset + window)
        const references = [
          { kind: "block" as const, block: from },
          ...block.content.flatMap((part) => part.kind === "block" && !part.block.equals(from) ? [{ kind: "block" as const, block: part.block }] : []),
        ]
        return [{ kind: "json", value: { ok: true, at, offset, ...(selection.limit === undefined ? {} : { limit: window }), remaining: Math.max(0, text.length - end), ...(end < text.length ? { next: end } : {}), ...(selection.warning === undefined ? {} : { warning: selection.warning }) } }, { kind: "text", text: text.slice(offset, end) }, ...references]
      }
      return [{ kind: "json", value: { ok: true, at, ...(selection.warning === undefined ? {} : { warning: selection.warning }) } }, ...this.#valuesOf(block).map((value) => ({ kind: "block" as const, block: value }))]
    }
    if (selection.offset !== undefined) throw new ProcessorFault("parse_failure", "load offset applies to one block")
    const stretch = this.#lineage(this.#priorRegisters(output).head).stretch(from, to)
    if (stretch === undefined) throw new ProcessorFault("address_not_found", "load range is not a forward stretch of this lineage")
    return [{ kind: "json", value: { ok: true, at, ...(selection.warning === undefined ? {} : { warning: selection.warning }) } }, ...stretch.map((block) => ({ kind: "block" as const, block: block.address }))]
  }

  /** A bare point reading resolves a pair to its value: a result Block
   * stands for the blocks it carried, so reading it reads those, however
   * many result shells stand between. Offset reads stay on the named
   * Block — the zipper suffix names that exact continuation spelling. */
  #valuesOf(block: Block): readonly Address[] {
    if (block.body.kind !== "result") return [block.address]
    const carried = block.body.content.flatMap((part) => part.kind === "block" ? [part.block] : [])
    if (carried.length === 0) return [block.address]
    return carried.flatMap((address) => this.#valuesOf(this.#block(address)))
  }

  /** The scalar value projection over one outside reference — the same
   * predicate the store block part and bare load answer: a receipt with
   * exactly one carried typed value denotes that value; a plural or
   * empty receipt denotes itself and meets the Tool's own domain check. */
  #transported(address: Address): Address {
    const values = this.#valuesOf(this.#block(address))
    return values.length === 1 ? values[0] as Address : address
  }

  /** §8: an offset-load result is a typed continuation of its source. The
   * source comes from immutable instruction bytes, not a continuation table. */
  #pageSource(address: Address): Address {
    const seen = new Set<string>()
    let current = address
    while (!seen.has(current.value)) {
      seen.add(current.value)
      const result = this.#memory.get(current)
      if (result?.body.kind !== "result") return current
      const request = this.#memory.get(result.body.call)
      if (request?.body.kind !== "output") return current
      const call = new CompletionView(request.body.completion).calls[result.body.at ?? 0]
      if (call?.tool !== "load" || !CanonicalCodec.isRecord(call.args)) return current
      const from = call.args["from"]
      const point = Array.isArray(from) && from.length === 1 ? from[0] : from
      const selection = this.#readSelectionObject(point)
      const paged = call.args["offset"] !== undefined || call.args["limit"] !== undefined || selection?.["offset"] !== undefined || selection?.["limit"] !== undefined
      if (!paged) return current
      const source = Resolver.recorded(selection?.["address"] ?? point, this.#graph.parents(request.address))
      if (source === undefined) return current
      current = source
    }
    return current
  }

  #callReferences(call: Call, addresses: Resolver): readonly Address[] {
    if (!this.#builtin(call.tool)) return [...addresses.argumentReferences(call.args).values()]
    if (call.tool !== "store" || !CanonicalCodec.isRecord(call.args) || !Array.isArray(call.args["blocks"])) return addresses.references(call.args)
    return Address.unique(call.args["blocks"].flatMap((block) => {
      if (!CanonicalCodec.isRecord(block) || !Array.isArray(block["content"])) return []
      return block["content"].flatMap((part) => {
        if (!CanonicalCodec.isRecord(part) || part["kind"] !== "block" || typeof part["block"] !== "string") return []
        const address = addresses.resolve(part["block"])
        return address === undefined ? [] : [address]
      })
    }))
  }

  #operand(addresses: Resolver, value: unknown): Address {
    try {
      return addresses.operand(value)
    } catch (error) {
      throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "address is not visible", { cause: error })
    }
  }

  /** A block part denotes one graph value, not the receipt that transported
   * it. Ordinary Blocks are fixed points; a result with one carried value is
   * followed recursively. Plural results cannot inhabit one block slot. */
  #valueOperand(addresses: Resolver, value: unknown): Address {
    const named = this.#operand(addresses, value)
    const values = this.#valuesOf(this.#block(named))
    if (values.length !== 1) throw new ProcessorFault("parse_failure", `store block operand names ${values.length} values; one block part requires exactly one`)
    return values[0] as Address
  }

  #fault(error: unknown): ProcessorFault {
    return error instanceof ProcessorFault ? error : new ProcessorFault("parse_failure", error instanceof Error ? error.message : "instruction failed", { cause: error })
  }


  #builtin(tool: string): boolean {
    return INSTRUCTIONS.some((held) => held.name === tool)
  }

  #block(hash: Address): Block {
    const block = this.#memory.get(hash)
    if (block === undefined) throw new ProcessorFault("invalid_registers", `register names no Block at ${hash}`)
    return block
  }
}
