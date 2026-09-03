import { Resolver } from "./resolver.ts"
import type { Lineage } from "./lineage.ts"
import { outputOf } from "./output.ts"
import { Dispatcher, type DispatchDecoded } from "./dispatch.ts"
import { ProcessorFault } from "./fault.ts"
import { forkParentsOf, frameCallOf, frameOf } from "./fork.ts"
import { Loop } from "./loop.ts"
import type { CompilerLimits, Context, Registers } from "./compile.ts"
import { ContextCompiler, INSTRUCTIONS } from "./compile.ts"
import type { HeadPort, LogPort, ToolPort, ToolRequest } from "./port.ts"
import type { Model, ModelResponse } from "../model/model.ts"
import { Address } from "../memory/address.ts"
import type { Block, Call, Content, Output, Provenance } from "../memory/block.ts"
import { BlockDraft, callsOf, childHeadOf, contentOf, faultContent } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Quote } from "../memory/quote.ts"
import { argumentCandidates, assertArgumentKeys, assertArguments } from "./schema.ts"
import { Accounting, totalSpent, type Resources, type Spent, type Wall } from "./accounting.ts"
import type { Instruction, Spelling } from "./instruction.ts"
import { relocateOperand } from "./instruction.ts"
import { loadInstruction } from "./load.ts"
import { assertVisible, blockAt, lineageAt, operandOf, transportedValue, systemOperand } from "./record.ts"
import { deriveRegisters, halted, priorRegisters } from "./registers.ts"
import { storeInstruction } from "./store.ts"

type Organ = Readonly<{ model: Model; compiler: ContextCompiler; outputWindow: number; resources: Resources }>

export type ProcessorOptions = Readonly<{
  memory: Memory
  model: Model
  tools: ToolPort
  head: HeadPort
  log?: LogPort
  limits: CompilerLimits & Readonly<{ outputWindow: number }>
  /** the declared resource table (§12); absent means no wall but the run budget */
  resources?: Resources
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

export type StepObserver = (spent: number, budget: number, halted: boolean) => void

/** CALL's facets: the closed call is the loop's — it forks and returns by
 * the calling convention below — so its instruction facets only read its
 * two operands, and it never executes inline. */
const callInstruction = (memory: Memory): Instruction => ({
  validate: (args, addresses) => {
    assertVisible(addresses, args)
    systemOperand(memory, addresses, args["system"])
    // base defaults to head — the closed window is the market's one call
    // shape ({prompt}); a caller that wants its window seen spells "base"
    if (args["base"] !== undefined && args["base"] !== "head" && args["base"] !== "base") operandOf(addresses, args["base"])
    const steps = args["steps"]
    if (steps !== undefined && (!Number.isSafeInteger(steps) || (steps as number) < 1)) throw new ProcessorFault("parse_failure", "call.steps must be a positive integer: the child's cycle budget")
  },
  relocate: (args, spelling) => {
    const relocated: Record<string, Json> = { ...args }
    // a path keeps its labels behind the root's canonical address
    const system = relocated["system"]
    if (typeof system === "string" && spelling.resolve(system) === undefined) {
      for (let cut = system.lastIndexOf("/"); cut > 0; cut = system.lastIndexOf("/", cut - 1)) {
        const root = spelling.resolve(system.slice(0, cut))
        if (root === undefined) continue
        relocated["system"] = `${spelling.addressOf(root)}${system.slice(cut)}`
        break
      }
    } else relocateOperand(relocated, "system", spelling)
    if (relocated["base"] === undefined) relocated["base"] = "head"
    else if (relocated["base"] !== "head" && relocated["base"] !== "base") relocateOperand(relocated, "base", spelling)
    return relocated
  },
  references: (args, addresses) => {
    const named = addresses.references(args)
    if (!CanonicalCodec.isRecord(args)) return named
    try {
      const { root, system } = systemOperand(memory, addresses, args["system"])
      return Address.unique([...named, root, system])
    } catch {
      return named
    }
  },
  execute: () => {
    throw new ProcessorFault("unknown_tool", "tool call has no instruction semantics")
  },
})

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
  readonly #accounting: Accounting
  /** THE INSTRUCTION SET's semantics, one entry per built-in name in
   * INSTRUCTIONS: each instruction's four facets stand in its own module. */
  readonly #instructions: Readonly<Record<string, Instruction>>
  #absorb: (() => void) | undefined
  #guard: (() => Wall | undefined) | undefined
  readonly #json = new CanonicalCodec()
  readonly #listeners = new Set<(head: Address) => void>()
  #lifetime = new AbortController()

  constructor(options: ProcessorOptions) {
    this.#memory = options.memory
    this.#graph = new Graph(options.memory)
    this.#head = options.head
    this.#organ = this.#organOf(options.model, options.limits, options.resources ?? {})
    this.#instructions = {
      load: loadInstruction(this.#memory, this.#graph),
      store: storeInstruction(this.#memory, this.#graph),
      call: callInstruction(this.#memory),
    }
    this.#accounting = new Accounting(options.memory, this.#graph, (tool) => this.#builtin(tool))
    this.#dispatcher = new Dispatcher({
      semantics: {
        appendResult: (output, at, lead, content) => this.#appendResult(output, at, lead, content),
        block: (address) => this.#block(address),
        builtin: (tool) => this.#builtin(tool),
        compile: (registers) => this.#organ.compiler.compile(registers),
        decode: (output, context) => this.#decode(output, context),
        derive: (head) => this.#derive(head),
        execute: (output, call, addresses, page) => this.#execute(output, call, addresses, page),
        halted: (registers) => this.#halted(registers),
        priorRegisters: (output) => priorRegisters(this.#memory, this.#graph, output),
        transported: (address) => transportedValue(this.#memory, address),
      },
    })
    this.#loop = new Loop({
      tools: options.tools,
      lifetime: () => this.#lifetime.signal,
      ...(options.log === undefined ? {} : { log: options.log }),
      transition: {
        absorb: () => this.#absorb?.(),
        callerAt: (frame) => this.#callerAt(frame),
        callAt: (frame) => frameCallOf(this.#memory, this.#graph, this.#block(frame)),
        capacity: () => this.#organ.resources,
        commit: (head) => this.#commit(head),
        exhaustAt: (head, wall) => this.#exhaustAt(head, wall),
        wallAt: () => this.#wall(),
        fork: (request) => this.#fork(request),
        haltedAt: (head) => this.#halted(this.#derive(head)),
        framesAt: (tip) => this.#openFrames(tip),
        land: (call, at, tip, content) => this.#appendResult(this.#block(call), at, tip, content),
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

  #organOf(model: Model, limits: ProcessorOptions["limits"], resources: Resources): Organ {
    if (!Number.isSafeInteger(limits.outputWindow) || limits.outputWindow <= 0) throw new Error("outputWindow must be a positive integer")
    for (const [name, value] of Object.entries(resources)) {
      if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) < 0)) throw new Error(`resources.${name} must be a non-negative integer`)
    }
    return { model, compiler: new ContextCompiler(this.#memory, this.#graph, limits), outputWindow: limits.outputWindow, resources }
  }

  /** THE ORGAN SWAP: the model, its windows and its resource table move as
   * one, at any moment. A cycle in flight keeps the organ it started under;
   * the next cycle on any line takes this one. The executor is never rebuilt. */
  assemble(model: Model, limits: ProcessorOptions["limits"], resources: Resources = this.#organ.resources): void {
    this.#organ = this.#organOf(model, limits, resources)
  }

  /** The declared resource table the standing organ runs under. */
  get resources(): Resources {
    return this.#organ.resources
  }

  /** THE SPEND: the standing contract's whole consumption — the top line
   * folded from its contract, plus every live child folded from its frame
   * entry. A returned child already stands inside the top line's fold. */
  spent(): Spent {
    const top = this.#accounting.spent(this.#selectedHead())
    const children = this.#loop.frameHeads().map((head) => this.#accounting.spent(head))
    return children.length === 0 ? top : totalSpent([top, ...children], top.contract)
  }

  /** The spend of one line from its own start — a frame's own cost. */
  spentAt(head: Address): Spent {
    return this.#accounting.spent(head)
  }

  /** THE WALL, read before a cycle: the first exhausted flow of the
   * contract, or the world's own guard, or nothing. Steps are the run's
   * own wall and are counted by the loop; a flow without a declared number
   * has no wall. */
  #wall(): Wall | undefined {
    const { tokens, acts } = this.#organ.resources
    if (tokens !== undefined || acts !== undefined) {
      const spent = this.spent()
      if (tokens !== undefined && spent.tokens.total >= tokens) return { exhausted: "tokens", spent: spent.tokens.total, budget: tokens }
      if (acts !== undefined && spent.acts >= acts) return { exhausted: "acts", spent: spent.acts, budget: acts }
    }
    return this.#guard?.()
  }

  /** THE GUARD DOOR: one outside wall predicate — the world's walls, the
   * deadline and the progress guard — asked before every cycle beside the
   * contract's flows. The watchdog transition stays the loop's own: an
   * outside wall becomes a fact at the next cycle boundary, never through
   * a public exhaust. */
  guard(door: () => Wall | undefined): void {
    if (this.#guard !== undefined) throw new Error("the guard door is already connected")
    this.#guard = door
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

  /** THE RETURN: the caller head and child head are sufficient. The frame
   * and caller relation derive from the child's primary lineage. */
  #returnAt(tip: Address, head: Address): Address {
    if (frameOf(this.#memory, this.#graph, head) === undefined) throw new ProcessorFault("invalid_registers", "returned head has no frame")
    return this.#memory.append(BlockDraft.result(undefined, [{ kind: "block", block: head }], { lead: tip }))
  }

  /** The line's unreturned frames: frame entries named by call receipts for
   * which no unpaired return carries a child head deriving that frame. Walked
   * from the tip to `root` (a frame's own entry) or the line's start. A value
   * edge that is not an authenticated frame entry is simply not a fork. */
  #openFrames(tip: Address, root?: Address): readonly Address[] {
    const receipts: Address[] = []
    const returned = new Set<string>()
    for (const block of lineageAt(this.#memory, this.#graph, tip).blocks.toReversed()) {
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
          if (request?.body.kind === "output" && callsOf(request.body.items)[block.body.at ?? 0]?.tool === "call") {
            for (const part of block.body.content) {
              if (part.kind !== "block") continue
              const named = this.#memory.get(part.block)
              if (named !== undefined && frameCallOf(this.#memory, this.#graph, named) !== undefined) receipts.push(part.block)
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
      lineage = lineageAt(this.#memory, this.#graph, tip)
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
    if (frameCallOf(this.#memory, this.#graph, request) !== undefined) return none
    const answered = new Set<number>()
    for (let held = at + 1; held < blocks.length; held += 1) {
      const block = blocks[held] as Block
      if (block.body.kind === "result" && block.body.call?.equals(request.address) === true) answered.add(block.body.at ?? 0)
    }
    let decoded: DispatchDecoded
    try {
      decoded = this.#decode(request.body, this.#organ.compiler.compile(priorRegisters(this.#memory, this.#graph, request)))
    } catch {
      return none
    }
    return { requests: this.#dispatcher.externals(request, decoded, answered), resting: !sawWord }
  }

  subscribeProjection(listener: () => void): () => void {
    return this.#loop.subscribe(listener)
  }

  input(content: Content, provenance: Provenance): Address {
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
  async run(maxSteps: number, signal?: AbortSignal, run?: number, observeStep?: StepObserver): Promise<RunResult> {
    const lease = this.#lease(signal)
    let steps = 0
    for (;;) {
      const seen = this.#loop.continues
      const before = steps
      const result = await this.#loop.run(maxSteps - steps, lease, run, (legSpent, halted) => observeStep?.(before + legSpent, maxSteps, halted))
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
    const call = callsOf(output.body.items)[request.at]
    if (call?.tool !== "call") throw new ProcessorFault("invalid_registers", "fork request does not name a call slot")
    const parents = forkParentsOf(this.#graph, output, call)
    if (parents === undefined) throw new ProcessorFault("invalid_registers", "fork request names an address its caller never recorded")
    const [lead, ...references] = parents
    return this.#memory.append(BlockDraft.output({
      status: "completed",
      items: [{ kind: "json", value: { fork: request.at } }],
    }, lead as Address, "processor", references))
  }

  /** The frame entry's primary predecessor derives the caller frame. */
  #callerAt(frame: Address): Address | undefined {
    const entry = this.#block(frame)
    if (frameCallOf(this.#memory, this.#graph, entry) === undefined || entry.body.kind !== "output") {
      throw new ProcessorFault("invalid_registers", "frame does not name a frame entry")
    }
    return priorRegisters(this.#memory, this.#graph, entry).frame
  }

  /** A child returns its head directly. A halt over open children is a wait;
   * every other terminal is a head. Loop alone appends the one result that
   * delivers it to the caller. */
  #returnedAt(headAddress: Address, frame: Address): Address | undefined {
    const registers = this.#derive(headAddress)
    if (registers.frame?.equals(frame) !== true) return undefined
    const head = this.#block(registers.head)
    if (head.address.equals(frame)) return undefined
    if (head.body.kind !== "output") return undefined
    if (head.body.status !== "completed") return head.address
    if (callsOf(head.body.items).length > 0) return undefined
    return this.#openFrames(head.address, frame).length === 0 ? head.address : undefined
  }

  /** One instruction cycle contains exactly one accepted model response. */
  async #stepAt(head: Address, options: StepOptions): Promise<StepResult> {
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
    let response: ModelResponse
    try {
      response = await this.#infer(organ.model, context, options.observe ?? true, options.signal)
    } catch (error) {
      if (options.signal?.aborted === true || options.isCurrent?.() === false) throw new DOMException("cycle superseded", "AbortError")
      if (error instanceof ProcessorFault) throw error
      throw new ProcessorFault("infer_failed", "the model did not complete the cycle", { cause: error })
    }
    if (options.signal?.aborted === true || options.isCurrent?.() === false) throw new DOMException("cycle superseded", "AbortError")
    const modelOutput = outputOf(response)
    const addresses = Resolver.from(context.addresses)
    const recorded = this.#recordedOutput(modelOutput, addresses, cycle, context.tools)
    const calls = callsOf(recorded.items)
    if (recorded.status !== "completed" && calls.length > 0) {
      throw new ProcessorFault("parse_failure", "a terminal model output cannot request an instruction")
    }
    if (this.#json.stringify(Quote.outputJson(recorded)).length > organ.outputWindow) {
      throw new ProcessorFault("output_overflow", "the model output exceeds the output window")
    }

    const references = Address.unique([
      ...addresses.references(contentOf(recorded.items)),
      ...calls.flatMap((call) => this.#callReferences(call, addresses)),
    ])
    const output = this.#memory.append(BlockDraft.output(recorded, cycle.head, "model", references))
    if (recorded.status !== "completed") return { head: output, halted: true }
    const dispatched = this.#dispatcher.dispatch(this.#block(output), context, this.#derive(output))
    return {
      head: dispatched.registers.head,
      halted: this.#halted(dispatched.registers),
      ...(dispatched.requests === undefined ? {} : { requests: dispatched.requests }),
    }
  }

  /** THE WATCHDOG FACT: `{ error: "watchdog", exhausted, spent, budget }`
   * — which flow hit its wall and the two numbers that show it. */
  #exhaustAt(headAddress: Address, wall: Wall): Address {
    if (!Number.isSafeInteger(wall.budget) || wall.budget < 0) throw new Error("wall budget must be a non-negative integer")
    const registers = this.#derive(headAddress)
    if (this.#halted(registers)) return registers.head
    const draft = BlockDraft.output(
      { status: "watchdog", items: [{ kind: "json", value: { error: "watchdog", exhausted: wall.exhausted, spent: wall.spent, budget: wall.budget } }] },
      registers.head,
      "processor",
    )
    return this.#memory.append(draft)
  }

  #trapAt(headAddress: Address, fault: ProcessorFault): Address {
    const registers = this.#derive(headAddress)
    if (this.#halted(registers)) return registers.head
    return this.#memory.append(BlockDraft.output({ status: "incomplete", items: faultContent(fault.code, fault.message) }, registers.head, "processor"))
  }

  async #infer(model: Model, context: Context, observe: boolean, signal?: AbortSignal): Promise<ModelResponse> {
    if (signal === undefined) return model.respond(context, undefined, observe)
    if (signal.aborted) throw new DOMException("cycle superseded", "AbortError")
    let rejectAbort: ((reason: DOMException) => void) | undefined
    const interrupted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
    const abort = (): void => rejectAbort?.(new DOMException("cycle superseded", "AbortError"))
    signal.addEventListener("abort", abort, { once: true })
    try {
      return await Promise.race([model.respond(context, signal, observe), interrupted])
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }

  #decode(output: Output, context: Context): DispatchDecoded {
    if (output.status !== "completed") throw new ProcessorFault("parse_failure", `model status ${output.status} is not an instruction boundary`)
    const calls = callsOf(output.items)
    const definitions = new Map(context.tools.map((tool) => [tool.name, tool] as const))
    const addresses = Resolver.from(context.addresses)
    const faults = new Map<number, ProcessorFault>()
    for (const [at, call] of calls.entries()) {
      try {
        const definition = definitions.get(call.tool)
        if (definition === undefined) {
          // THE RETURN CYCLE refuses by name: with no tool table the wall
          // stood, and the fault says what reaches the caller instead
          throw new ProcessorFault("unknown_tool", context.tools.length === 0
            ? `no tool answers this output: the wall stood and these words return as the frame's head — the call to ${call.tool} is refused, the words stand`
            : `tool ${call.tool} is not in the instruction set`)
        }
        this.#validateCall(call, addresses, definition)
      } catch (error) {
        faults.set(at, error instanceof ProcessorFault ? error : new ProcessorFault("parse_failure", error instanceof Error ? error.message : "instruction failed", { cause: error }))
      }
    }
    return { calls, addresses, faults }
  }

  /** The schema owns keys and shape; between them an instruction reads its
   * own operands, and an outside tool's arguments keep every reference
   * visible — the outside Tool owns the domain semantics. */
  #validateCall(call: Call, addresses: Resolver, definition: Context["tools"][number]): void {
    try {
      assertArgumentKeys(definition, call.args)
    } catch (error) {
      throw new ProcessorFault("parse_failure", error instanceof Error ? error.message : `${call.tool} arguments do not match their schema`, { cause: error })
    }
    const instruction = this.#instructions[call.tool]
    if (instruction === undefined) {
      try {
        addresses.assertArgumentReferences(call.args)
      } catch (error) {
        throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "an argument names an invisible address", { cause: error })
      }
    } else {
      instruction.validate(call.args as { readonly [key: string]: Json }, addresses)
    }
    try {
      assertArguments(definition, call.args)
    } catch (error) {
      throw new ProcessorFault("parse_failure", error instanceof Error ? error.message : `${call.tool} arguments do not match their schema`, { cause: error })
    }
  }

  #execute(output: Block, call: Call, addresses: Resolver, page: number): Content {
    if (output.body.kind !== "output" || !CanonicalCodec.isRecord(call.args)) throw new ProcessorFault("parse_failure", "invalid instruction Block")
    const instruction = this.#instructions[call.tool]
    if (instruction === undefined) throw new ProcessorFault("unknown_tool", `tool ${call.tool} has no instruction semantics`)
    return instruction.execute(call.args, addresses, output, page)
  }

  #appendResult(output: Block, at: number, lead: Address, content: Content): Address {
    if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "result call is not an output Block")
    return this.#memory.append(BlockDraft.result(output.address, content, { at, lead }))
  }

  #derive(head: Address): Registers {
    return deriveRegisters(this.#memory, this.#graph, head)
  }

  #halted(registers: Registers): boolean {
    return halted(this.#memory, registers)
  }

  /** THE RECORDED OUTPUT: the model's spoken calls respelled as the record
   * keeps them — register words and visible designations resolved to
   * canonical addresses by each instruction's own relocation — and, when
   * the exact reading is unlawful, the schema's packed-argument recoveries
   * tried in order. */
  #recordedOutput(output: Output, resolver: Resolver, registers: Registers, tools: Context["tools"]): Output {
    const definitions = new Map(tools.map((tool) => [tool.name, tool] as const))
    const spelling: Spelling = {
      resolve: (value) => {
        if (value === "head") return registers.head
        if (value === "base") return registers.base
        if (value === "tag") return registers.tag
        if (value === "frame") return registers.frame
        return resolver.resolve(value)
      },
      addressOf: (address) => resolver.addressOf(address),
    }
    const relocate = (call: Call, source: Json): Call => {
      if (!CanonicalCodec.isRecord(source)) return { kind: "call", tool: call.tool, args: source }
      const instruction = this.#instructions[call.tool]
      return { kind: "call", tool: call.tool, args: instruction === undefined ? { ...source } : instruction.relocate(source, spelling) }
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
      ...output,
      items: output.items.map((item) => item.kind === "call" ? canonical(item) : item),
    }
  }

  /** The typed parents a recorded call carries: an instruction names its
   * own; an outside tool's are every reference its arguments resolve. */
  #callReferences(call: Call, addresses: Resolver): readonly Address[] {
    const instruction = this.#instructions[call.tool]
    return instruction === undefined
      ? [...addresses.argumentReferences(call.args).values()]
      : instruction.references(call.args, addresses)
  }

  #builtin(tool: string): boolean {
    return INSTRUCTIONS.some((held) => held.name === tool)
  }

  #block(address: Address): Block {
    return blockAt(this.#memory, address)
  }
}
