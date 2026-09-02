import { Resolver } from "./resolver.ts"
import { Lineage } from "./lineage.ts"
import { callsOf } from "./completion.ts"
import { Dispatcher, type DispatchDecoded, type InstructionOutcome } from "./dispatch.ts"
import { ProcessorFault } from "./fault.ts"
import { forkOf, frameOf } from "./fork.ts"
import { Loop } from "./loop.ts"
import type { CompilerLimits, Context, Registers } from "./compile.ts"
import { ContextCompiler, INSTRUCTIONS } from "./compile.ts"
import type { HeadPort, LogPort, ToolPort, ToolRequest } from "./port.ts"
import type { Model } from "../model/model.ts"
import { Address } from "../memory/address.ts"
import type { Block, Call, Completion, Content, Part, Provenance } from "../memory/block.ts"
import { BlockDraft, blocksOf, childHeadOf, contentJson, faultContent, valueContent } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Sequence } from "../memory/sequence.ts"
import { Tree } from "../memory/tree.ts"
import { argumentCandidates, assertArgumentKeys, assertArguments } from "./schema.ts"

type Organ = Readonly<{ model: Model; compiler: ContextCompiler; outputWindow: number }>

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

export type RunResult = Readonly<{
  head: Address
  halted: boolean
  steps: number
}>

export type StepObserver = (spent: number, budget: number) => void

type StoredPart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Address | number }>
type StoredBlock = Readonly<{ content: readonly StoredPart[] }>
type ReadSelection = Readonly<{ from: Address; to: Address; offset?: number; limit?: number }>

/** The line span one character slice covers, in the coordinate a file
 * preview or grep -n speaks: a line offset copied into a character offset
 * is then visible at the first page instead of being read as content. */
const lineSpan = (text: string, offset: number, end: number): Readonly<{ from: number; to: number; of: number }> => {
  if (text === "") return { from: 0, to: 0, of: 0 }
  // a newline terminates the line before it; the final character, newline
  // or not, opens no further line — the count a preview or wc -l gives
  let at = 0
  let from = 1
  for (; at < offset; at += 1) if (text.charCodeAt(at) === 10) from += 1
  let to = from
  for (; at < end - 1; at += 1) if (text.charCodeAt(at) === 10) to += 1
  let of = to
  for (; at < text.length - 1; at += 1) if (text.charCodeAt(at) === 10) of += 1
  return { from, to, of }
}

const lineCount = (text: string): number => lineSpan(text, 0, text.length).of

/** The finite deterministic executor of one or more head-named computation
 * spaces through one Model port. */
export class Processor {
  readonly #memory: Memory
  readonly #graph: Graph
  readonly #head: HeadPort
  /** THE ORGAN: the model and the windows it answers under, moved as one
   * by `assemble`. A cycle keeps the organ it started under; the next cycle
   * on any line takes the standing one. */
  #organ: Organ
  readonly #dispatcher: Dispatcher
  readonly #loop: Loop
  #absorb: (() => void) | undefined
  readonly #json = new CanonicalCodec()
  readonly #listeners = new Set<(head: Address) => void>()
  #lifetime = new AbortController()

  constructor(options: ProcessorOptions) {
    this.#memory = options.memory
    this.#graph = new Graph(options.memory)
    this.#head = options.head
    this.#organ = this.#organOf(options.model, options.limits)
    this.#dispatcher = new Dispatcher({
      semantics: {
        appendFault: (output, at, fault) => this.#appendFault(output, at, fault),
        appendResult: (output, at, lead, content, references) => this.#appendResult(output, at, lead, content, references ?? []),
        block: (address) => this.#block(address),
        builtin: (tool) => this.#builtin(tool),
        compile: (registers) => this.#organ.compiler.compile(registers),
        decode: (completion, context) => this.#decode(completion, context),
        derive: (head) => this.#derive(head),
        execute: (output, call, addresses, page) => this.#execute(output, call, addresses, page),
        halted: (registers) => this.#halted(registers),
        priorRegisters: (output) => this.#priorRegisters(output),
        transported: (address) => this.#transported(address),
      },
    })
    this.#loop = new Loop({
      tools: options.tools,
      lifetime: () => this.#lifetime.signal,
      ...(options.log === undefined ? {} : { log: options.log }),
      transition: {
        absorb: () => this.#absorb?.(),
        callerAt: (frame) => this.#callerAt(frame),
        commit: (head) => this.#commit(head),
        exhaustAt: (head, maxSteps) => this.#exhaustAt(head, maxSteps),
        fork: (request) => this.#fork(request),
        haltedAt: (head) => this.#halted(this.#derive(head)),
        framesAt: (tip) => this.#openFrames(tip),
        land: (call, at, tip, content) => this.#landAt(call, at, tip, content),
        returnAt: (tip, head) => this.#returnAt(tip, head),
        openAt: (tip) => this.#openAt(tip),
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

  #organOf(model: Model, limits: ProcessorOptions["limits"]): Organ {
    if (!Number.isSafeInteger(limits.outputWindow) || limits.outputWindow <= 0) throw new Error("outputWindow must be a positive integer")
    return { model, compiler: new ContextCompiler(this.#memory, this.#graph, limits), outputWindow: limits.outputWindow }
  }

  /** THE ORGAN SWAP: the model and its windows move as one, at any moment.
   * A cycle in flight keeps the organ it started under; the next cycle on
   * any line takes this one. The executor is never rebuilt. */
  assemble(model: Model, limits: ProcessorOptions["limits"]): void {
    this.#organ = this.#organOf(model, limits)
  }

  /** Select the first primary computation space. A standing selection is
   * restored from its durable head and cannot be replaced by startup. */
  start(head: Address): Registers {
    const standing = this.#head.read()
    if (standing !== undefined && !standing.equals(head)) throw new ProcessorFault("invalid_registers", "processor already has a selected head")
    const registers = this.#derive(head)
    if (standing === undefined) this.#commit(head)
    if (this.#lifetime.signal.aborted) {
      this.#lifetime = new AbortController()
      this.#loop.restart()
    }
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
    return this.#organ.compiler.compile(this.registers)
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

  projection(): readonly Address[] {
    return this.#loop.projection()
  }

  /** THE WAKE DOOR: a continuation-worthy result landed while no run stood;
   * the world door begins the next pass. */
  wake(door: () => void): void {
    this.#loop.wake(door)
  }

  /** No open slots and no live frames in flight. */
  get quiet(): boolean {
    return this.#loop.quiet
  }

  /** No cycle, slot, frame, or recorded obligation can still advance this
   * execution. This is the Machine lifecycle boundary for epoch rotation. */
  get quiescent(): boolean {
    const selected = this.#head.read()
    const atGenesis = selected !== undefined && this.#memory.get(selected)?.body.kind === "data"
    return !this.#loop.running && this.#loop.quiet && !this.openWork() && (this.halted || atGenesis)
  }

  /** The RECORD's open work at the selected head: a request awaiting its
   * dispatch, or a trailing bundle with unanswered slots — what power-on
   * must resume. */
  openWork(): boolean {
    const head = this.#head.read()
    if (head === undefined) return false
    const block = this.#memory.get(head)
    if (block?.body.kind === "output" && !this.#halted(this.#derive(head))) return true
    return this.#openAt(head).requests.length > 0 || this.#openFrames(head).length > 0
  }

  /** THE LANDING: one paired tool result appended on the line whose tip stands. */
  #landAt(call: Address, at: number, tip: Address, content: Content): Address {
    return this.#appendResult(this.#block(call), at, tip, content)
  }

  /** THE RETURN: the caller head and child head are sufficient. The frame
   * and caller relation derive from the child's primary lineage. */
  #returnAt(tip: Address, head: Address): Address {
    if (frameOf(this.#memory, this.#graph, head) === undefined) throw new ProcessorFault("invalid_registers", "returned head has no frame")
    return this.#memory.append(BlockDraft.result(undefined, valueContent(head), { lead: tip }))
  }

  /** The line's unreturned frames: frame entries named by call receipts for
   * which no unpaired return carries a child head deriving that frame. Walked
   * from the tip to `root` (a frame's own entry) or the line's start. A value
   * edge that is not an authenticated frame entry is simply not a fork. */
  #openFrames(tip: Address, root?: Address): readonly Address[] {
    const receipts: Address[] = []
    const returned = new Set<string>()
    for (const block of this.#lineage(tip).blocks.toReversed()) {
      if (root?.equals(block.address) === true) break
      if (block.body.kind === "result") {
        if (block.body.call === undefined) {
          const head = childHeadOf(block.body)
          if (head !== undefined) {
            const frame = frameOf(this.#memory, this.#graph, head)
            if (frame !== undefined) returned.add(frame.value)
          }
        } else {
          const request = this.#memory.get(block.body.call)
          if (request?.body.kind === "output" && callsOf(request.body.completion)[block.body.at ?? 0]?.tool === "call") {
            for (const part of block.body.content) {
              if (part.kind !== "block") continue
              const named = this.#memory.get(part.block)
              if (named !== undefined && this.#frameCall(named) !== undefined) receipts.push(part.block)
            }
          }
        }
      }
    }
    return receipts.filter((entry) => !returned.has(entry.value))
  }

  /** The unanswered external slots of the trailing request at this tip.
   * Empty when the tip IS the request (the step road re-dispatches it
   * whole, builtins included) or when no request trails. `resting` is
   * true when no word stands above the open work. */
  #openAt(tip: Address): Readonly<{ requests: readonly ToolRequest[]; resting: boolean }> {
    const none = { requests: [] as readonly ToolRequest[], resting: false }
    let lineage: Lineage
    try {
      lineage = this.#lineage(tip)
    } catch {
      return none
    }
    const blocks = lineage.blocks
    let at = blocks.length - 1
    let sawWord = false
    for (; at >= 0; at -= 1) {
      const kind = (blocks[at] as Block).body.kind
      if (kind === "input") { sawWord = true; continue }
      if (kind === "result") continue
      break
    }
    const request = blocks[at]
    if (request === undefined || request.body.kind !== "output" || at === blocks.length - 1) return none
    if (this.#frameCall(request) !== undefined) return none
    const answered = new Set<number>()
    for (let held = at + 1; held < blocks.length; held += 1) {
      const block = blocks[held] as Block
      if (block.body.kind === "result" && block.body.call?.equals(request.address) === true) answered.add(block.body.at ?? 0)
    }
    let decoded: DispatchDecoded
    try {
      decoded = this.#decode(request.body.completion, this.#organ.compiler.compile(this.#priorRegisters(request)))
    } catch {
      return none
    }
    return { requests: this.#dispatcher.externals(request, decoded, answered), resting: !sawWord }
  }

  subscribeProjection(listener: () => void): () => void {
    return this.#loop.subscribe(listener)
  }

  input(content: Content, provenance: Provenance = "world"): Address {
    const registers = this.registers
    const address = this.#memory.append(BlockDraft.input(content, registers.head, provenance))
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

  /** The run drives to quiet: a leg yields when concurrent slot service starts under the uniform
   * form, and the rest between legs holds through mid-join landings —
   * only a completed join (or quiet) continues it, so a bundle costs one
   * waking pass however many slots land. The signal tears the pass or
   * the rest. */
  async run(maxSteps = 256, signal?: AbortSignal, run?: number, observeStep?: StepObserver): Promise<RunResult> {
    const lease = this.#lease(signal)
    let steps = 0
    for (;;) {
      const seen = this.#loop.continues
      const before = steps
      const result = await this.#loop.run(maxSteps - steps, lease, run, (legSpent) => observeStep?.(before + legSpent, maxSteps))
      steps += result.steps
      // the head re-reads after the leg: landings drained at its boundary
      // may already stand above the leg's own last cycle
      if ((result.halted && this.#loop.quiet) || steps >= maxSteps) return { ...result, steps, head: this.#selectedHead() }
      await this.#loop.awaitContinuation(lease, seen)
    }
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
    const call = callsOf(output.body.completion)[request.at]
    if (call?.tool !== "call") throw new ProcessorFault("invalid_registers", "fork request does not name a call slot")
    const parents = this.#forkParents(output, call)
    if (parents === undefined) throw new ProcessorFault("invalid_registers", "fork request names an address its caller never recorded")
    const [lead, ...references] = parents
    return this.#memory.append(BlockDraft.output({
      stop: "halt",
      content: [{ kind: "json", value: { fork: { call: output.address.value, at: request.at } } }],
      call,
    }, lead as Address, "processor", references))
  }

  /** THE FORK'S PARENTS, read from the record alone: the caller's prior
   * head leads, the request follows, then every address the call's
   * arguments name as the caller recorded it. Fork mints them and frame
   * authentication re-derives them — one reading, no window, so the
   * register fold is a function of the record and nothing else. */
  #forkParents(caller: Block, call: Call): readonly Address[] | undefined {
    const parents = this.#graph.parents(caller.address)
    const lead = parents[0]
    if (lead === undefined) return undefined
    const references = Resolver.recordedReferences(call.args, parents)
    return references === undefined ? undefined : Address.unique([lead, caller.address, ...references])
  }

  /** The frame entry's primary predecessor derives the caller frame. */
  #callerAt(frame: Address): Address | undefined {
    const entry = this.#block(frame)
    if (this.#frameCall(entry) === undefined || entry.body.kind !== "output") {
      throw new ProcessorFault("invalid_registers", "frame does not name a frame entry")
    }
    return this.#priorRegisters(entry).frame
  }

  /** A child returns its head directly. A halt over open children is a wait;
   * every other terminal is a head. Loop alone appends the one result that
   * delivers it to the caller. */
  #returnedAt(headAddress: Address, frame: Address): Address | undefined {
    const registers = this.#derive(headAddress)
    if (registers.frame?.equals(frame) !== true) return undefined
    const head = this.#block(registers.head)
    if (head.body.kind !== "output") return undefined
    if (head.body.completion.stop !== "halt") return head.address
    if (callsOf(head.body.completion).length > 0) return undefined
    return this.#openFrames(head.address, frame).length === 0 ? head.address : undefined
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
    const organ = this.#organ
    const context = organ.compiler.compile(cycle)
    let completion: Completion
    try {
      completion = await this.#infer(organ.model, context, options.observe ?? true, options.signal)
    } catch (error) {
      if (options.signal?.aborted === true || options.isCurrent?.() === false) throw new DOMException("cycle superseded", "AbortError")
      if (error instanceof ProcessorFault) throw error
      throw new ProcessorFault("infer_failed", "the model did not complete the cycle", { cause: error })
    }
    if (options.signal?.aborted === true || options.isCurrent?.() === false) throw new DOMException("cycle superseded", "AbortError")
    const addresses = Resolver.from(context.addresses)
    const recorded = this.#recordedCompletion(completion, addresses, cycle, context.tools)
    const calls = callsOf(recorded)
    if (recorded.stop !== "halt" && calls.length > 0) {
      throw new ProcessorFault("parse_failure", "a terminal model completion cannot request an instruction")
    }
    if (this.#json.stringify(this.#completionJson(recorded)).length > organ.outputWindow) {
      throw new ProcessorFault("output_overflow", "the model completion exceeds the output window")
    }

    const references = Address.unique([
      ...addresses.references(recorded.content),
      ...calls.flatMap((call) => this.#callReferences(call, addresses)),
    ])
    const output = this.#memory.append(BlockDraft.output(recorded, cycle.head, "model", references))
    if (recorded.stop !== "halt") return { head: output, halted: true }
    const dispatched = this.#dispatcher.dispatch(this.#block(output), context, this.#derive(output))
    return {
      head: dispatched.registers.head,
      halted: this.#halted(dispatched.registers),
      ...(dispatched.requests === undefined ? {} : { requests: dispatched.requests }),
    }
  }

  #exhaustAt(headAddress: Address, maxSteps: number): Address {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    const registers = this.#derive(headAddress)
    if (this.#halted(registers)) return registers.head
    const draft = BlockDraft.output(
      { stop: "watchdog", content: [{ kind: "json", value: { error: "watchdog", maxSteps } }] },
      registers.head,
      "processor",
    )
    return this.#memory.append(draft)
  }

  #trapAt(headAddress: Address, fault: ProcessorFault): Address {
    const registers = this.#derive(headAddress)
    if (this.#halted(registers)) return registers.head
    return this.#memory.append(BlockDraft.output({ stop: "trap", content: faultContent(fault.code, fault.message) }, registers.head, "processor"))
  }

  async #infer(model: Model, context: Context, observe: boolean, signal?: AbortSignal): Promise<Completion> {
    if (signal === undefined) return model.complete(context, undefined, observe)
    if (signal.aborted) throw new DOMException("cycle superseded", "AbortError")
    let rejectAbort: ((reason: DOMException) => void) | undefined
    const interrupted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
    const abort = (): void => rejectAbort?.(new DOMException("cycle superseded", "AbortError"))
    signal.addEventListener("abort", abort, { once: true })
    try {
      return await Promise.race([model.complete(context, signal, observe), interrupted])
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }

  #decode(completion: Completion, context: Context): DispatchDecoded {
    if (completion.call !== undefined && completion.calls !== undefined) throw new ProcessorFault("parse_failure", "completion has two call notations")
    if (completion.stop !== "halt") throw new ProcessorFault("parse_failure", `model stop ${completion.stop} is not an instruction boundary`)
    const calls = callsOf(completion)
    const definitions = new Map(context.tools.map((tool) => [tool.name, tool] as const))
    const addresses = Resolver.from(context.addresses)
    const faults = new Map<number, ProcessorFault>()
    for (const [at, call] of calls.entries()) {
      try {
        const definition = definitions.get(call.tool)
        if (definition === undefined) throw new ProcessorFault("unknown_tool", `tool ${call.tool} is not in the instruction set`)
        this.#validateCall(call, addresses, definition)
      } catch (error) {
        faults.set(at, error instanceof ProcessorFault ? error : new ProcessorFault("parse_failure", error instanceof Error ? error.message : "instruction failed", { cause: error }))
      }
    }
    return { calls, addresses, faults }
  }

  #validateCall(call: Call, addresses: Resolver, definition: Context["tools"][number]): void {
    try {
      assertArgumentKeys(definition, call.args)
    } catch (error) {
      throw new ProcessorFault("parse_failure", error instanceof Error ? error.message : `${call.tool} arguments do not match their schema`, { cause: error })
    }
    const args = call.args as { readonly [key: string]: Json }
    if (call.tool !== "store") {
      try {
        // LOAD owns its exact operand positions. Tree path labels are data
        // even when one happens to look address-like; scanning the whole
        // argument would create a second, accidental reference grammar.
        if (this.#builtin(call.tool)) {
          if (call.tool !== "load") addresses.assertVisibleReferences(call.args)
        } else {
          addresses.argumentReferences(call.args)
        }
      } catch (error) {
        throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "an argument names an invisible address", { cause: error })
      }
    }
    switch (call.tool) {
      case "load":
        this.#readSelections(args, addresses)
        break
      case "store":
        this.#storedBlocks(args["blocks"], addresses)
        break
      case "set_base":
        this.#operand(addresses, args["address"])
        break
      case "call":
        this.#operand(addresses, args["system"])
        if (args["base"] !== "head" && args["base"] !== "base") this.#operand(addresses, args["base"])
        break
      default:
        break // the schema owns shape; the outside Tool owns domain semantics
    }
    try {
      assertArguments(definition, call.args)
    } catch (error) {
      throw new ProcessorFault("parse_failure", error instanceof Error ? error.message : `${call.tool} arguments do not match their schema`, { cause: error })
    }
  }

  #execute(output: Block, call: Call, addresses: Resolver, page: number): InstructionOutcome {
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
        return { content: valueContent(...roots) }
      }
      case "load": {
        const content: Part[] = []
        for (const [at, selection] of this.#readSelections(args, addresses).entries()) content.push(...this.#read(selection, at, output, page))
        return { content }
      }
      case "set_base": {
        const target = this.#operand(addresses, args["address"])
        return {
          content: valueContent(target),
          references: [target],
        }
      }
      default:
        throw new ProcessorFault("unknown_tool", `tool ${call.tool} has no instruction semantics`)
    }
  }

  #appendResult(output: Block, at: number, lead: Address, content: Content, references: readonly Address[] = []): Address {
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "result call is not an output Block")
    return this.#memory.append(BlockDraft.result(output.address, content, { at, lead }, references))
  }

  #appendFault(output: Block, at: number, fault: ProcessorFault): Registers {
    return this.#derive(this.#appendResult(output, at, output.address, faultContent(fault.code, fault.message)))
  }

  #derive(head: Address): Registers {
    let registers: Registers | undefined
    for (const block of this.#lineage(head).blocks) {
      if (registers === undefined) {
        if (block.body.kind !== "data") throw new ProcessorFault("invalid_registers", "a computation has no declaration")
        registers = { head: block.address, base: block.address, tag: block.address }
        continue
      }

      switch (block.body.kind) {
        case "data": {
          // a declaration by shape, never by position: the leading record
          // names the namespace as a typed parent, or the line is invalid
          const declared = block.content.find((part) => part.kind === "json")
          const configured = declared?.kind === "json" && CanonicalCodec.isRecord(declared.value) ? declared.value : undefined
          if (configured === undefined || Resolver.recorded(configured["namespace"], block.parents) === undefined) {
            throw new ProcessorFault("invalid_registers", "a data Block on the primary line is not a declaration")
          }
          const prior = this.#block(registers.head)
          const first = prior.parents.length === 0
          registers = {
            head: block.address,
            base: first ? block.address : registers.base,
            tag: block.address,
          }
          break
        }
        case "bytes":
          throw new ProcessorFault("invalid_registers", "opaque bytes cannot enter a primary computation line")
        case "input":
          registers = { ...registers, head: block.address }
          break
        case "output": {
          const call = this.#frameCall(block)
          registers = call === undefined
            ? { ...registers, head: block.address }
            : {
                head: block.address,
                base: this.#recordedCallBase(block, call, registers),
                tag: registers.tag,
                frame: block.address,
              }
          break
        }
        case "result":
          registers = this.#registersOfResult(block, registers)
          break
      }
    }
    if (registers === undefined) throw new ProcessorFault("invalid_registers", "the computation lineage is empty")
    return registers
  }

  #registersOfResult(result: Block, prior: Registers): Registers {
    if (result.body.kind !== "result") throw new ProcessorFault("invalid_registers", "Block is not a result")
    if (result.body.call === undefined) return { ...prior, head: result.address }
    const callBlock = this.#block(result.body.call)
    if (callBlock.body.kind !== "output") throw new ProcessorFault("invalid_registers", "result does not answer an output")
    const calls = callsOf(callBlock.body.completion)
    const at = result.body.at ?? 0
    const call = calls[at]
    const status = result.body.content.find((held) => held.kind === "json")
    if (call?.tool !== "set_base" || status?.kind !== "json" || !CanonicalCodec.isRecord(status.value) || status.value["ok"] !== true || !CanonicalCodec.isRecord(call.args)) {
      return { ...prior, head: result.address }
    }
    const target = Resolver.recorded(call.args["address"], this.#graph.parents(callBlock.address))
    if (target === undefined) throw new ProcessorFault("invalid_registers", "set_base target is not recorded as a typed parent")
    return { ...prior, head: result.address, base: this.#project(prior.head, target) }
  }

  #recordedCallBase(block: Block, call: Call, prior: Registers): Address {
    if (block.body.kind !== "output" || !CanonicalCodec.isRecord(call.args)) throw new ProcessorFault("invalid_registers", "invalid call frame")
    const operand = call.args["base"]
    if (operand === "head") return block.address
    if (operand === "base") return prior.base
    const target = Resolver.recorded(operand, this.#graph.parents(block.address))
    if (target === undefined) throw new ProcessorFault("invalid_registers", "call base is not recorded as a typed parent")
    return this.#project(block.address, target)
  }

  /** Only a processor-minted FRAME ENTRY opens a frame. A model's scalar
   * call is an ordinary bundle and remains on the caller lineage until JOIN.
   * Authentication is historically invariant: the entry's own bytes and
   * parents against the caller's recorded call — its slot, its canonical
   * arguments, its typed parents — never a compiled window. */
  #frameCall(block: Block): Call | undefined {
    const fork = forkOf(block)
    if (fork === undefined || block.body.kind !== "output") return undefined
    const entryCall = block.body.completion.call
    if (entryCall === undefined) return undefined
    const callerAddress = Address.of(fork.call)
    if (callerAddress === undefined) return undefined
    const caller = this.#memory.get(callerAddress)
    if (caller?.body.kind !== "output") return undefined
    const call = callsOf(caller.body.completion)[fork.at]
    if (call?.tool !== "call" || this.#json.stringify(call.args) !== this.#json.stringify(entryCall.args)) return undefined
    const expected = this.#forkParents(caller, call)
    return expected !== undefined && Address.same(expected, this.#graph.parents(block.address)) ? entryCall : undefined
  }

  #priorRegisters(output: Block): Registers {
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "Block is not an output")
    const head = this.#graph.parents(output.address)[0]
    if (head === undefined) throw new ProcessorFault("invalid_registers", "output has no preceding head")
    return this.#derive(head)
  }

  #halted(registers: Registers): boolean {
    const block = this.#block(registers.head)
    if (block.body.kind !== "output") return false
    if (block.body.completion.stop !== "halt") return true
    return callsOf(block.body.completion).length === 0 && registers.frame === undefined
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
        return this.#json.stringify(contentJson(block.body.content))
      case "output":
        return this.#json.stringify(this.#completionJson(block.body.completion))
      case "bytes": {
        const payload = Payload.open(this.#memory, block.address)
        return payload.isText() ? payload.text() : this.#json.stringify({ mediaType: block.body.mediaType, size: block.body.size })
      }
    }
  }

  #completionJson(completion: Completion): Json {
    return {
      stop: completion.stop,
      content: contentJson(completion.content),
      ...(completion.call === undefined ? {} : { call: completion.call as unknown as Json }),
      ...(completion.calls === undefined ? {} : { calls: completion.calls as unknown as Json }),
    }
  }

  #recordedCompletion(completion: Completion, resolver: Resolver, registers: Registers, tools: Context["tools"]): Completion {
    const definitions = new Map(tools.map((tool) => [tool.name, tool] as const))
    const relocate = (call: Call, source: Json): Call => {
      if (!CanonicalCodec.isRecord(source)) return { tool: call.tool, args: source }
      const args: Record<string, Json> = { ...source }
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
          const from = args["from"]
          const modified = args["path"] !== undefined || args["to"] !== undefined || args["offset"] !== undefined || args["limit"] !== undefined
          const relocateFrom = (value: Json): Json => {
            if (typeof value !== "string") return value
            const address = resolve(value)
            if (address === undefined) return value
            const source = args["offset"] === undefined && args["limit"] === undefined ? address : this.#pageSource(address)
            return resolver.addressOf(source)
          }
          if (Array.isArray(from)) {
            const relocated = from.map(relocateFrom)
            const recorded = relocated.filter((value, at) => {
              const spelling = this.#json.stringify(value)
              return relocated.findIndex((held) => this.#json.stringify(held) === spelling) === at
            })
            args["from"] = recorded.length === 1 && modified
              ? recorded[0] as Json
              : recorded
          } else if (typeof from === "string") {
            const value = relocateFrom(from)
            args["from"] = modified ? value : [value]
          }
          operand("to")
          break
        }
        case "store": {
          const source = args["blocks"]
          if (!Array.isArray(source)) break
          args["blocks"] = source.map((block): Json => {
            if (!CanonicalCodec.isRecord(block)) return block
            const sourceContent = block["content"]
            if (!Object.hasOwn(block, "content")) return block
            const parts: readonly Json[] = Array.isArray(sourceContent) ? sourceContent : [sourceContent as Json]
            const recorded = parts.map((part): Json => {
              if (!CanonicalCodec.isRecord(part) || part["kind"] !== "block") return part
              const operand = part["block"]
              if (typeof operand === "number") return part
              if (typeof operand !== "string") return part
              const address = resolve(operand)
              return address === undefined ? part : { ...part, block: resolver.addressOf(address) }
            })
            return { ...block, content: this.#canonicalTree(recorded) }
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
    const canonical = (call: Call): Call => {
      const definition = definitions.get(call.tool)
      if (definition === undefined) return relocate(call, call.args)
      const candidates = argumentCandidates(definition, call.args).map((candidate) => relocate(call, candidate))
      for (const candidate of candidates) {
        try {
          this.#validateCall(candidate, resolver, definition)
          return candidate
        } catch {
          // The exact reading always wins when lawful. Later candidates are
          // schema-derived recoveries for a degraded packed argument.
        }
      }
      return candidates[0] ?? relocate(call, call.args)
    }
    return {
      stop: completion.stop,
      content: completion.content,
      ...(completion.call === undefined ? {} : { call: canonical(completion.call) }),
      ...(completion.calls === undefined ? {} : { calls: completion.calls.map(canonical) }),
      // the provider's reasoning record rides the completion untouched; it is
      // not words, so #completionJson never counts it against the output window
      ...(completion.reasoning === undefined ? {} : { reasoning: completion.reasoning }),
    }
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
          : `store blocks[${at}] must be exactly { content: Part | Part[] }`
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
    const path = args["path"]
    const to = args["to"]
    if (to !== undefined && (args["offset"] !== undefined || args["limit"] !== undefined)) throw new ProcessorFault("parse_failure", "load to is exclusive with offset and limit")
    if (path !== undefined && to !== undefined) throw new ProcessorFault("parse_failure", "load path is exclusive with to")
    const { offset: explicitOffset, limit } = Processor.#pageBounds(args["offset"], args["limit"])
    const points = this.#readPoints(source, addresses)
    if (to !== undefined && points.length !== 1) throw new ProcessorFault("parse_failure", "load to requires point cardinality")
    if (path !== undefined && points.length !== 1) throw new ProcessorFault("parse_failure", "load path requires point cardinality")
    const spelledSource = Array.isArray(source) ? source[0] : source
    const selected = path === undefined ? points : [this.#treeSelection(points[0] as Address, path, typeof spelledSource === "string" ? spelledSource : this.#json.stringify(spelledSource ?? null))]
    if (to !== undefined) return [{ from: selected[0] as Address, to: this.#operand(addresses, to) }]

    if (!Array.isArray(source) && path === undefined && explicitOffset === undefined && limit === undefined) {
      throw new ProcessorFault("parse_failure", "point load must record from as a vector")
    }
    const offset = explicitOffset ?? (limit === undefined ? undefined : 0)
    return selected.map((point): ReadSelection => {
      const from = offset === undefined ? point : this.#pageSource(point)
      return { from, to: from, ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }) }
    })
  }

  #readPoints(source: Json | undefined, addresses: Resolver): readonly Address[] {
    const values = Array.isArray(source) ? source : [source]
    if (values.length === 0) throw new ProcessorFault("parse_failure", "load from must not be empty")
    return Address.unique(values.map((held) => this.#point(addresses, held)))
  }

  /** One read point: a visible designation, or a path spelled under a
   * visible binding — the binding's Tree folded by the remaining labels. */
  #point(addresses: Resolver, value: unknown): Address {
    let located: Readonly<{ address: Address; path: readonly string[] }>
    try {
      located = addresses.locate(value)
    } catch (error) {
      throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "address is not visible", { cause: error })
    }
    return located.path.length === 0 ? located.address : this.#treeSelection(located.address, [...located.path], typeof value === "string" ? value : this.#json.stringify(value as Json))
  }

  /** A Tree path is a derived graph selector, not another Resolver grammar.
   * Its root is the sole admitted capability; immutable labelled edges make
   * the selected address deterministic and replayable without host names. */
  #treeSelection(root: Address, value: Json, spelled: string): Address {
    if (!Array.isArray(value) || value.length === 0 || value.some((label) => typeof label !== "string" || label === "")) {
      throw new ProcessorFault("parse_failure", "load path must be a non-empty array of non-empty Tree labels")
    }
    const labels = value as readonly string[]
    let cursor = root
    for (const [at, label] of labels.entries()) {
      // The fault teaches at the point of failure: which value the path
      // descended, what it is, and the mending act (a live model spelled a
      // Payload as `from` and a sibling file as `path`, then walked away).
      const under = at === 0 ? `from (${spelled})` : `label ${this.#json.stringify(labels[at - 1] ?? "")}`
      const tree = Tree.of(this.#memory.get(cursor))
      if (tree === undefined) {
        throw new ProcessorFault("parse_failure", `load path ${this.#json.stringify(labels.slice(at))} descends ${under}, which is ${this.#valueKind(cursor)}, not a Tree. A path reads only the labels of a Tree: load that value with no path, or spell from as the Tree that holds ${this.#json.stringify(label)}.`)
      }
      const next = tree.get(label)
      if (next === undefined) {
        const held = tree.entries.map((entry) => entry.label)
        const listed = held.length === 0 ? "none" : `${held.slice(0, 24).join(", ")}${held.length > 24 ? `, … ${held.length - 24} more` : ""}`
        const sugar = label.includes("/") ? " — a path item is one label; spell a descent as separate items" : ""
        throw new ProcessorFault("address_not_found", `load path ${this.#json.stringify(labels)} does not stand in the selected Tree: ${under} holds no label ${this.#json.stringify(label)}; its labels are ${listed}${sugar}.`)
      }
      cursor = next
    }
    return cursor
  }

  /** The one spelling of what a non-Tree value is, for a fault that names it. */
  #valueKind(address: Address): string {
    const block = this.#block(address)
    return block.body.kind === "bytes" ? `a ${block.body.mediaType} Payload of ${block.body.size} bytes` : `a ${block.body.kind} block`
  }

  #read(selection: ReadSelection, at: number, output: Block, page: number): Content {
    const { from, to } = selection
    if (from.equals(to)) {
      const block = this.#block(from)
      // a value reads as text by its bytes, not its label: a page of a
      // binary is refused naming the operands the model used, the medium
      // and the size — never an operand it did not write
      const payload = block.body.kind === "bytes" ? Payload.open(this.#memory, from) : undefined
      const textual = payload?.isText()
      if (payload !== undefined && selection.offset !== undefined && textual !== true) {
        throw new ProcessorFault("parse_failure", `load limit and offset page a text value; this value is ${payload.mediaType} of ${payload.size} bytes and not UTF-8 text: load it with neither for its descriptor, and read the medium with a modality or place it with write_file`)
      }
      if (selection.offset !== undefined || textual === true) {
        const offset = selection.offset ?? 0
        const text = this.#readable(block)
        if (offset > 0 && offset >= text.length) {
          throw new ProcessorFault("parse_failure", `load offset ${offset} is past the end: the text has ${text.length} characters (${lineCount(text)} lines), so the last page starts below ${text.length}`)
        }
        const window = Math.min(selection.limit ?? page, page)
        const end = Math.min(text.length, offset + window)
        const references = [
          { kind: "block" as const, block: from },
          ...block.content.flatMap((part) => part.kind === "block" && !part.block.equals(from) ? [{ kind: "block" as const, block: part.block }] : []),
        ]
        return [{ kind: "json", value: { ok: true, at, offset, ...(selection.limit === undefined ? {} : { limit: window }), remaining: Math.max(0, text.length - end), ...(end < text.length ? { next: end } : {}), line: lineSpan(text, offset, end) } }, { kind: "text", text: text.slice(offset, end) }, ...references]
      }
      return [{ kind: "json", value: { ok: true, at } }, ...this.#valuesOf(block).map((value) => ({ kind: "block" as const, block: value }))]
    }
    if (selection.offset !== undefined) throw new ProcessorFault("parse_failure", "load offset applies to one block")
    const stretch = this.#lineage(this.#priorRegisters(output).head).stretch(from, to)
    if (stretch === undefined) throw new ProcessorFault("address_not_found", "load range is not a forward stretch of this lineage")
    return [{ kind: "json", value: { ok: true, at } }, ...stretch.map((block) => ({ kind: "block" as const, block: block.address }))]
  }

  /** A bare point reading resolves a pair to its value: a result Block
   * stands for the blocks it carried, so reading it reads those, however
   * many result shells stand between. Offset reads stay on the named
   * Block — the zipper suffix names that exact continuation spelling. */
  #valuesOf(block: Block): readonly Address[] {
    if (block.body.kind !== "result") return [block.address]
    const carried = blocksOf(block.body.content)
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
      const request = result.body.call === undefined ? undefined : this.#memory.get(result.body.call)
      if (request?.body.kind !== "output") return current
      const call = callsOf(request.body.completion)[result.body.at ?? 0]
      if (call?.tool !== "load" || !CanonicalCodec.isRecord(call.args)) return current
      const from = call.args["from"]
      const point = Array.isArray(from) && from.length === 1 ? from[0] : from
      const paged = call.args["offset"] !== undefined || call.args["limit"] !== undefined
      if (!paged) return current
      const source = Resolver.recorded(point, this.#graph.parents(request.address))
      if (source === undefined) return current
      current = source
    }
    return current
  }

  #callReferences(call: Call, addresses: Resolver): readonly Address[] {
    if (!this.#builtin(call.tool)) return [...addresses.argumentReferences(call.args).values()]
    if (call.tool === "load" && CanonicalCodec.isRecord(call.args)) {
      try {
        const roots = this.#readPoints(call.args["from"], addresses)
        const selections = this.#readSelections(call.args, addresses)
        return Address.unique([...roots, ...selections.flatMap((selection) => [selection.from, selection.to])])
      } catch {
        // A malformed call still becomes an observable slot fault. Recording
        // that request must not execute its selector a second time and abort
        // the whole model transition; retain only operands that already
        // resolve independently of the rejected operation.
        return addresses.references([
          ...(call.args["from"] === undefined ? [] : [call.args["from"]]),
          ...(call.args["to"] === undefined ? [] : [call.args["to"]]),
        ])
      }
    }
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

  #builtin(tool: string): boolean {
    return INSTRUCTIONS.some((held) => held.name === tool)
  }

  #block(hash: Address): Block {
    const block = this.#memory.get(hash)
    if (block === undefined) throw new ProcessorFault("invalid_registers", `register names no Block at ${hash}`)
    return block
  }
}
