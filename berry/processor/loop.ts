import { Address } from "../memory/address.ts"
import type { Call, Content } from "../memory/block.ts"
import { faultContent, valueContent } from "../memory/block.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Resources, Wall } from "./accounting.ts"
import { ProcessorFault } from "./fault.ts"
import type { RunResult, StepResult } from "./processor.ts"
import type { LogPort, ToolAnswerPort, ToolPort, ToolRequest } from "./port.ts"

/** The landings owed at a boundary run in arrival order and once. */
const drain = (landings: Array<() => void>): void => {
  for (const settle of landings.splice(0)) settle()
}

/** THE SLOT KEY: a request and its slot number — the one identity a slot's
 * service, its landing, and its revival share. */
const slotKey = (request: ToolRequest): string => `${request.output.value}#${request.at}`

/** An answer with no outside act to acknowledge: a receipt, or the port's
 * own fault standing in for a broken tool. */
const plain = (content: Content): ToolAnswerPort => ({ content, commit: () => undefined, abandon: () => undefined })

/** THE TOP LINE as a slot owner: its lease is the processor lifetime, and a
 * new lifetime is a new owner — an answer served under the old one finds no
 * slot it may land in. */
type Line = Readonly<{ kind: "line"; signal: AbortSignal }>

/** One live frame and the head currently selected for its line. No
 * future/callback/caller copy is identity: every relation is read from the
 * frame entry the receipt names and the child head carried by the return. */
type FrameObservation = {
  kind: "frame"
  frame: Address
  head: Address
  /** THE LEASE: the frame's own cancellation, composed under the caller's
   * and the lifetime's into `signal`. A closed frame loses the right to
   * land or return, and every descendant's signal closes with it. */
  lease: AbortController
  signal: AbortSignal
  /** One patience wall for the frame's whole life. A wake resumes what
   * remains; it never mints a fresh budget. */
  limit: number
  remaining: number
  landings: Array<() => void>
  driving: boolean
}

/** A slot's owner: the top line under one lifetime, or one live frame.
 * Every owner holds a lease; a landing lands only while it stands. */
type Owner = Line | FrameObservation

type LoopOptions = Readonly<{
  tools: ToolPort
  transition: Readonly<{
    /** Service the door's staged words at the instruction boundary. */
    absorb(): void
    callerAt(frame: Address): Address | undefined
    /** the call a live frame entry names, as the record spells it */
    callAt(frame: Address): Call | undefined
    /** the declared capacities: open slots, live frames, fork depth */
    capacity(): Resources
    commit(head: Address): void
    exhaustAt(head: Address, wall: Wall): Address
    /** the contract's first exhausted flow, read before a cycle */
    wallAt(): Wall | undefined
    fork(request: ToolRequest): Address
    haltedAt(head: Address): boolean
    /** Append one ordinary tool result on the line whose tip stands. */
    land(call: Address, at: number, tip: Address, content: Content): Address
    /** Append one return carrying only the caller tip and returned child
     * head. The frame is derived from the child head's primary lineage. */
    returnAt(tip: Address, head: Address): Address
    /** The unanswered external slots of the trailing request at this tip —
     * the revival read: a line whose slots died with a host restarts
     * them instead of stepping past open work. `resting` is true when no
     * word stands above the open work — nothing new to think about, the
     * landings own the continuation. Empty when the tip IS the request
     * (the step road re-dispatches it whole). */
    openAt(tip: Address): Readonly<{ requests: readonly ToolRequest[]; resting: boolean }>
    /** The line's unreturned frames at this tip — frame entries a receipt
     * names for which no return carries a deriving child head. The boot
     * revival read. */
    framesAt(tip: Address): readonly Address[]
    returnedAt(head: Address, frame: Address): Address | undefined
    snapshot(): Address
    stepAt(head: Address, options: Readonly<{ signal?: AbortSignal; observe?: boolean; isCurrent?: () => boolean }>): Promise<StepResult>
    trapAt(head: Address, fault: ProcessorFault): Address
  }>
  /** Slot service lives on the processor lifetime, never on one run: an
   * interrupt tears the foreground pass alone. */
  lifetime: () => AbortSignal
  log?: LogPort
}>

/**
 * THE RECEIPT FORM (the operator's resolution, 2026-08-30, evening): a
 * `call` is an ordinary tool — its slot answers AT ONCE with a receipt
 * naming the forked frame (the frame entry's address, the one identity),
 * so a bundle of calls completes like any tool bundle and the model
 * speaks over the receipts. The frame's RETURN is a later block on the
 * caller's line carrying the child head — and EVERY return wakes its live
 * caller: the model supervises each arrival and may relaunch a broken
 * child. Tool slots still land by arrival and only their bundle's last
 * landing wakes. Nothing blocks and nothing suspends: a waiting line is
 * simply wakeable — by a landing, a return, or any word.
 *
 * THE SLOT LAW: one registry holds every open slot with the owner that
 * serves it, the top line and every frame alike, and every owner holds a
 * lease — the lifetime for the top line, a closable lease for a frame. A
 * slot holds at most one live service lease and accepts at most one
 * landing: revival and a wake serve only what the registry does not hold,
 * a torn lifetime serves the durable slot again under a new owner. A
 * landing lands only for the owner the registry still names while its
 * lease stands: the result stands on the line first, then the Tool learns
 * commit; a late answer — a closed frame's, a stopped lifetime's — is
 * abandoned. A frame's terminal closes its unfinished
 * descendants: they lose the right to land or return, their late outcomes
 * create no block, and outside cancellation is best-effort — an effect
 * already performed is not undone. Every return therefore has exactly one
 * live caller.
 */
export class Loop {
  readonly #tools: ToolPort
  readonly #transition: LoopOptions["transition"]
  readonly #log: LogPort | undefined
  readonly #listeners = new Set<() => void>()
  readonly #frames = new Map<string, FrameObservation>()
  /** THE SLOT REGISTRY: every open slot by key, with the owner that serves it. */
  readonly #slots = new Map<string, Owner>()
  /** the top line under the current lifetime — a new lifetime is a new owner */
  #line: Line
  /** top landings deferred while a pass runs — the cycle is the atom */
  readonly #landings: Array<() => void> = []
  readonly #rests = new Set<() => void>()
  readonly #lifetime: () => AbortSignal
  #running = false
  #continues = 0
  #wake: (() => void) | undefined

  constructor(options: LoopOptions) {
    this.#tools = options.tools
    this.#transition = options.transition
    this.#lifetime = options.lifetime
    this.#log = options.log
    this.#line = this.#lineOf()
  }

  #lineOf(): Line {
    return { kind: "line", signal: this.#lifetime() }
  }

  /** A new processor lifetime derives live work from the standing record.
   * Host-owned observations from the torn lifetime carry no authority into
   * it; open slots and frames will be adopted again by `run`. */
  restart(): void {
    this.#slots.clear()
    this.#frames.clear()
    this.#landings.splice(0)
    this.#line = this.#lineOf()
  }

  /** THE WAKE DOOR: a continuation-worthy result landed while no run stood;
   * the connected door begins the next pass. */
  wake(door: () => void): void {
    if (this.#wake !== undefined) throw new Error("the wake door is already connected")
    this.#wake = door
  }

  /** No open slots and no live frames: the machine's work is at rest. */
  get quiet(): boolean {
    return this.#slots.size === 0 && this.#frames.size === 0
  }

  get running(): boolean {
    return this.#running
  }

  /** The count of continuation-worthy moments so far — a tool bundle's
   * join, a frame's return, quiet. A rest taken with a stale count wakes
   * at once: the moment fired during the leg, at its landing drain. */
  get continues(): number {
    return this.#continues
  }

  /** Rest until a CONTINUATION-worthy moment: a tool bundle's join, a
   * frame's return, or quiet. A mid-join TOOL landing is deliberately not
   * one — only the bundle's last landing wakes — while EVERY return is. */
  awaitContinuation(signal: AbortSignal, seen: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const woken = (): void => {
        this.#rests.delete(woken)
        signal.removeEventListener("abort", onAbort)
        resolve()
      }
      const onAbort = (): void => {
        this.#rests.delete(woken)
        reject(signal.reason ?? new DOMException("run interrupted", "AbortError"))
      }
      this.#rests.add(woken)
      signal.addEventListener("abort", onAbort, { once: true })
      if (signal.aborted) onAbort()
      else if (this.quiet || this.#continues !== seen) woken()
    })
  }

  projection(): readonly Address[] {
    return Address.unique([
      this.#transition.snapshot(),
      ...[...this.#frames.values()].map((observation) => observation.head),
    ])
  }

  /** The live frames' heads — the children whose spend the top line does
   * not yet hold, because their returns have not landed. */
  frameHeads(): readonly Address[] {
    return [...this.#frames.values()].map((observation) => observation.head)
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async run(maxSteps: number, signal?: AbortSignal, run?: number, observeStep?: (spent: number, halted: boolean) => void): Promise<RunResult> {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    let steps = 0
    this.#log?.info("run_started", this.#state({ maxSteps, ...(run === undefined ? {} : { run }) }))
    this.#running = true
    try {
      // Recovery is a read of the standing line, once per run. Fresh calls
      // are adopted directly by #slot; the map makes this scan idempotent.
      this.#transition.absorb()
      drain(this.#landings)
      for (const frame of this.#transition.framesAt(this.#transition.snapshot())) this.#adopt(frame, frame, maxSteps, run)
      while (steps < maxSteps) {
        this.#transition.absorb()
        drain(this.#landings)
        // revival at the line's tip: slots a dead host left unanswered are
        // serviced again instead of stepped past; with no word above the open
        // work the run rests — the landings own the continuation
        const open = this.#transition.openAt(this.#transition.snapshot())
        const revived = this.#startSlots(this.#line, open.requests, maxSteps, run)
        if (revived > 0) this.#log?.info("slots_revived", { slots: revived, ...(run === undefined ? {} : { run }) })
        if (open.requests.length > 0 && open.resting) {
          this.#log?.info("run_resting", this.#state({ steps, ...(run === undefined ? {} : { run }) }))
          return { head: this.#transition.snapshot(), halted: false, steps }
        }
        // THE WALL, before the cycle: a contract flow already exhausted
        // refuses the next model pass — the refusal is free, the overshoot
        // at most the cycle that crossed it, and it stands as a fact
        const wall = this.#transition.wallAt()
        if (wall !== undefined) {
          const head = this.#transition.exhaustAt(this.#transition.snapshot(), wall)
          this.#transition.commit(head)
          this.#log?.warn("run_exhausted", this.#state({ steps, exhausted: wall.exhausted, spent: wall.spent, budget: wall.budget, ...(run === undefined ? {} : { run }) }))
          return { head, halted: this.#transition.haltedAt(head), steps }
        }
        this.#log?.trace("cycle_started", this.#state({ step: steps + 1, ...(run === undefined ? {} : { run }) }))
        const cycle = this.#transition.snapshot()
        let result: StepResult
        try {
          result = await this.#transition.stepAt(cycle, { ...(signal === undefined ? {} : { signal }), isCurrent: () => this.#transition.snapshot().equals(cycle) })
          signal?.throwIfAborted()
          if (!this.#transition.snapshot().equals(cycle)) throw new DOMException("cycle superseded", "AbortError")
        } catch (error) {
          if (this.#interrupted(error, signal)) this.#log?.info("cycle_interrupted", this.#state({ step: steps + 1, ...(run === undefined ? {} : { run }) }))
          this.#trap(error, signal, run)
        }
        steps += 1
        this.#transition.commit(result.head)
        this.#log?.trace("cycle_committed", this.#state({ step: steps, halted: result.halted, requests: result.requests?.length ?? 0, ...(run === undefined ? {} : { run }) }))
        // Every committed cycle is observed, the halting one included: a
        // wake that halts with the same words each time is exactly the
        // repetition the progress monitor exists to name (thirty halting
        // wakes once passed unobserved to the watchdog wall); the observer
        // hears `halted` so budget marks stay off a task that has ended.
        observeStep?.(steps, result.halted)
        if (result.requests !== undefined) {
          this.#startSlots(this.#line, result.requests, maxSteps, run)
          drain(this.#landings) // receipts land here, at the cycle boundary
          const waiting = result.requests.some((held) => this.#slots.has(slotKey(held)))
          if (waiting) {
            this.#log?.info("run_yielded", this.#state({ steps, slots: result.requests.length, ...(run === undefined ? {} : { run }) }))
            return { head: this.#transition.snapshot(), halted: false, steps }
          }
          continue // every slot answered at once (a calls-only bundle): the same leg passes over the receipts
        }
        if (result.halted) {
          this.#log?.info("run_completed", this.#state({ steps, halted: true, ...(run === undefined ? {} : { run }) }))
          return { head: this.#transition.snapshot(), halted: true, steps }
        }
      }
      if (this.#transition.haltedAt(this.#transition.snapshot())) {
        return { head: this.#transition.snapshot(), halted: true, steps }
      }
      const head = this.#transition.exhaustAt(this.#transition.snapshot(), { exhausted: "steps", spent: steps, budget: maxSteps })
      this.#transition.commit(head)
      this.#log?.warn("run_exhausted", this.#state({ steps, exhausted: "steps", budget: maxSteps, ...(run === undefined ? {} : { run }) }))
      return { head, halted: this.#transition.haltedAt(head), steps }
    } finally {
      this.#running = false
      drain(this.#landings)
    }
  }

  /** Start every slot the registry does not hold, under its owner. The
   * count started is the dispatch or revival count. THE CAPACITY LAW: a
   * request past a declared ceiling — open slots, live frames, fork depth —
   * is refused at once with the `capacity` fault, the frame lives, and
   * every sibling within the ceiling is served. */
  #startSlots(owner: Owner, requests: readonly ToolRequest[], maxSteps: number, run?: number): number {
    const fresh = requests.filter((request) => !this.#slots.has(slotKey(request)))
    // the slots open before this bundle: every registered slot is an
    // outside act in service (a receipt lands at once, a refusal too)
    const open = this.#slots.size
    for (const request of fresh) this.#slots.set(slotKey(request), owner)
    const capacity = this.#transition.capacity()
    let started = 0
    // THE RESOURCE ORDER: acts on one shared mutable resource run in the
    // order they were written, each starting when the one before it has
    // answered; a tool that names none, and a call, start at once (a live
    // model was told in twelve lines of prose never to put a write beside
    // its reader)
    const chains = new Map<string, Promise<void>>()
    for (const request of fresh) {
      const refusal = this.#refusal(request, owner, capacity, open + started)
      if (refusal !== undefined) {
        this.#log?.warn("slot_refused", { request: request.output.value, at: request.at, tool: request.tool, hint: refusal })
        this.#land(request, owner, plain(faultContent("capacity", refusal)))
        continue
      }
      if (request.tool !== "call") started += 1
      const resource = request.tool === "call" ? undefined : this.#resourceOf(request.tool)
      if (resource === undefined) {
        this.#slot(request, owner, maxSteps, run)
        continue
      }
      const prior = chains.get(resource) ?? Promise.resolve()
      chains.set(resource, prior.then(() => this.#serve(request, owner)))
    }
    if (owner.kind === "frame" && fresh.length > 0) this.#publish()
    return fresh.length
  }

  /** The ceiling a request would cross, named for the model, or nothing.
   * A fork counts the frames already live (a started fork is live at
   * once); an outside act counts the slots in service before it. */
  #refusal(request: ToolRequest, owner: Owner, capacity: Resources, openSlots: number): string | undefined {
    if (request.tool === "call") {
      const live = this.#frames.size
      if (capacity.frames !== undefined && live >= capacity.frames) return `capacity: ${live} live frames of ${capacity.frames}; wait for a return before forking again`
      const depth = this.#depthOf(owner) + 1
      if (capacity.depth !== undefined && depth > capacity.depth) return `capacity: fork depth ${depth} exceeds ${capacity.depth}; do this work in the current frame`
      return undefined
    }
    if (capacity.slots !== undefined && openSlots >= capacity.slots) return `capacity: ${openSlots} open slots of ${capacity.slots}; let a result land before requesting more`
    return undefined
  }

  /** The fork depth of an owner: the top line is 0, a frame one below its caller. */
  #depthOf(owner: Owner): number {
    let depth = 0
    let frame = owner.kind === "frame" ? owner.frame : undefined
    while (frame !== undefined) {
      depth += 1
      frame = this.#transition.callerAt(frame)
    }
    return depth
  }

  /** One return operation. The child head derives the source frame; caller
   * absence means the top line, otherwise the result lands on that frame's
   * line. There is no future id and no second completion channel. A frame
   * parked on its slots is resumed by their last landing alone. */
  #return(frame: Address, childHead: Address): void {
    const caller = this.#transition.callerAt(frame)
    if (caller === undefined) {
      const settle = (): void => {
        const head = this.#transition.returnAt(this.#transition.snapshot(), childHead)
        this.#transition.commit(head)
        this.#log?.info("return_landed", { frame: frame.value, head: childHead.value })
        this.#wakeIdle()
        this.#publish()
      }
      this.#atBoundary(settle)
      return
    }
    const parent = this.#frames.get(caller.value)
    if (parent === undefined) throw new ProcessorFault("invalid_registers", "a return has no live caller")
    parent.landings.push(() => {
      parent.head = this.#transition.returnAt(parent.head, childHead)
      this.#log?.info("return_landed", { frame: frame.value, head: childHead.value })
      this.#publish()
    })
    if (!parent.driving && this.#outstanding(parent) === 0) void this.#drive(parent)
  }

  /** The shared mutable resource a tool's acts land on, by its
   * declaration; nothing for a tool that names none. */
  #resourceOf(tool: string): string | undefined {
    return this.#tools.definitions.find((definition) => definition.name === tool)?.resource
  }

  /** One slot's service. A tool starts concurrently and lands by arrival. A call is
   * an ordinary tool whose answer is the receipt: the frame forks and the
   * slot answers NOW, naming the frame entry — the frame's one identity;
   * the return rides later. THE STANDING CALL: the same call — system,
   * base and argument as recorded — while its frame still lives answers
   * that frame's receipt again instead of forking a twin (a receipt is the
   * launch; a live model relaunched over its own standing receipts). A
   * declared `steps` is the child's own cycle wall, never above its caller's. */
  #slot(request: ToolRequest, owner: Owner, maxSteps: number, run?: number): void {
    if (request.tool === "call") {
      const standing = this.#standingCall(request, owner)
      if (standing !== undefined) {
        this.#log?.info("call_standing", { request: request.output.value, at: request.at, frame: standing.value })
        this.#land(request, owner, plain([...valueContent(standing), { kind: "text", text: `[this call already stands as frame #${standing.digest}, still running: its return arrives on this line as it lands; a different argument is a different call]\n` }]))
        return
      }
      const frame = this.#transition.fork(request)
      const asked = CanonicalCodec.isRecord(request.args) ? request.args["steps"] : undefined
      const limit = Number.isSafeInteger(asked) && (asked as number) > 0 ? Math.min(asked as number, maxSteps) : maxSteps
      this.#adopt(frame, frame, limit, run)
      this.#land(request, owner, plain(valueContent(frame)))
      return
    }
    void this.#serve(request, owner)
  }

  /** A live frame of this owner whose recorded call spells the same
   * system, base and argument as the request, or nothing. */
  #standingCall(request: ToolRequest, owner: Owner): Address | undefined {
    const spelling = new CanonicalCodec()
    const asked = spelling.stringify(request.args)
    for (const held of this.#frames.values()) {
      const caller = this.#transition.callerAt(held.frame)
      const sameOwner = owner.kind === "line" ? caller === undefined : caller?.equals(owner.frame) === true
      if (!sameOwner) continue
      const call = this.#transition.callAt(held.frame)
      if (call !== undefined && spelling.stringify(call.args) === asked) return held.frame
    }
    return undefined
  }

  async #serve(request: ToolRequest, owner: Owner): Promise<void> {
    const { signal } = owner
    try {
      const answer = await this.#tools.answer(request, signal)
      this.#land(request, owner, answer)
    } catch (error) {
      // a torn lifetime is suspension — the top line's slot stays open in
      // the record and the next power-on restarts it; a closed frame's slot
      // died with its frame; any other tear is the port's own failure, and
      // the slot answers it: the record never shows an open slot nobody serves
      if (signal.aborted) return
      this.#land(request, owner, plain(faultContent("tool_failed", error instanceof Error ? error.message : "tool failed")))
    }
  }

  /** THE LANDING: a result lands only for the owner the registry still
   * names while its lease stands — the result stands on the line, then the
   * Tool learns commit; any other answer is abandoned. The top line lands
   * at a cycle boundary, a frame at once. */
  #land(request: ToolRequest, owner: Owner, answer: ToolAnswerPort): void {
    if (owner.kind === "line") this.#atBoundary(() => this.#settle(owner, request, answer))
    else this.#settle(owner, request, answer)
  }

  #settle(owner: Owner, request: ToolRequest, answer: ToolAnswerPort): void {
    const key = slotKey(request)
    if (this.#slots.get(key) !== owner || owner.signal.aborted) {
      answer.abandon()
      return
    }
    if (owner.kind === "line") {
      const head = this.#transition.land(request.output, request.at, this.#transition.snapshot(), answer.content)
      this.#transition.commit(head)
      this.#slots.delete(key)
      answer.commit()
      const joined = ![...this.#slots].some(([held, holder]) => holder.kind === "line" && held.startsWith(`${request.output.value}#`))
      if (joined) {
        this.#log?.info("join_landed", { request: request.output.value })
        this.#wakeIdle()
      }
      this.#publish()
      return
    }
    owner.head = this.#transition.land(request.output, request.at, owner.head, answer.content)
    this.#slots.delete(key)
    answer.commit()
    this.#publish()
    if (this.#outstanding(owner) === 0 && !owner.driving) void this.#drive(owner)
  }

  #outstanding(owner: FrameObservation): number {
    let held = 0
    for (const line of this.#slots.values()) if (line === owner) held += 1
    return held
  }

  /** A top landing appends at a cycle boundary: behind the pass in flight,
   * or at once on an idle loop. */
  #atBoundary(settle: () => void): void {
    if (this.#running) this.#landings.push(settle)
    else settle()
  }

  /** An idle loop resumes on the landing; a running one reaches it at its
   * next boundary. */
  #wakeIdle(): void {
    if (this.#running) return
    this.#continues += 1
    for (const woken of [...this.#rests]) woken()
    this.#wake?.()
  }

  /** Fresh and restored frames take the same road. A restored frame starts
   * at its durable entry; no orphan descendant is searched or selected. */
  #adopt(frame: Address, head: Address, maxSteps: number, run: number | undefined): void {
    if (this.#frames.has(frame.value)) return
    const lifetime = this.#lifetime()
    const caller = this.#transition.callerAt(frame)
    const parent = caller === undefined ? undefined : this.#frames.get(caller.value)
    const lease = new AbortController()
    const observation: FrameObservation = {
      kind: "frame",
      frame,
      head,
      lease,
      signal: AbortSignal.any([lifetime, ...(parent === undefined ? [] : [parent.signal]), lease.signal]),
      limit: maxSteps,
      remaining: maxSteps,
      landings: [],
      driving: false,
    }
    this.#frames.set(frame.value, observation)
    this.#publish()
    this.#log?.info("frame_started", { frame: frame.value, ...(run === undefined ? {} : { run }) })
    void this.#drive(observation, run)
  }

  /** One drive leg: returns from the frame's own children drain at each
   * cycle boundary, open slots park the drive until their last landing
   * resumes it, and a halt over unreturned forks parks it until a return
   * wakes it. Every end is a return — a trap or an exhausted budget
   * returns its terminal Block (a terminal child is itself a value). */
  async #drive(observation: FrameObservation, run?: number): Promise<void> {
    if (observation.driving) return
    observation.driving = true
    const { frame, signal } = observation
    try {
      drain(observation.landings)
      this.#startSlots(observation, this.#transition.openAt(observation.head).requests, observation.limit, run)
      while (observation.remaining > 0) {
        drain(observation.landings)
        if (this.#outstanding(observation) > 0) return // slots pending: the last landing resumes the drive
        const standing = this.#transition.returnedAt(observation.head, frame)
        if (standing !== undefined) {
          this.#finish(observation, standing, run)
          return
        }
        // the contract's wall closes a child the same way: its word stands,
        // the return cycle runs, and the terminal returns to the caller
        const wall = this.#transition.wallAt()
        if (wall !== undefined) {
          await this.#exhaust(observation, wall, run)
          return
        }
        const before = observation.head
        let result: StepResult
        try {
          result = await this.#transition.stepAt(observation.head, { signal, observe: false })
          signal.throwIfAborted() // the cycle fence: a closed lease stops the drive here, before anything lands
        } catch (error) {
          if (signal.aborted) throw error
          const terminal = this.#transition.trapAt(observation.head, error instanceof ProcessorFault ? error : new ProcessorFault("processor_failed", "the forked processor cycle failed", { cause: error }))
          this.#log?.fault("frame_trapped", { frame: frame.value, value: terminal.value, ...(run === undefined ? {} : { run }) })
          this.#finish(observation, terminal, run)
          return
        }
        observation.remaining -= 1
        observation.head = result.head
        this.#publish()
        // A return that arrived during the model pass is the next input on
        // this frame's line. The completed cycle stands first; then queued
        // returns land in arrival order before any calls it just requested
        // are dispatched. Draining here also closes the wait/return race:
        // an unchanged waiting head cannot park over an already-arrived
        // child value.
        drain(observation.landings)
        if (result.requests !== undefined) {
          this.#startSlots(observation, result.requests, observation.limit, run)
          continue // receipts may have answered every slot at once; the loop top parks if any remain
        }
        const delivered = this.#transition.returnedAt(observation.head, frame)
        if (delivered !== undefined) {
          this.#finish(observation, delivered, run)
          return
        }
        // No progress is the WAITING halt: Dispatcher refused this frame's
        // return because one of its own forks is still out. `halted` is a
        // top-line terminal projection and is deliberately false for a
        // frame, so identity of the immutable head is the fundamental
        // signal. Park once; the child's return wakes this exact frame.
        if (result.head.equals(before)) return
      }
      await this.#exhaust(observation, { exhausted: "steps", spent: observation.limit - observation.remaining, budget: observation.limit }, run)
    } catch (error) {
      // a closed lease is its caller's terminal, already stated; a torn
      // lifetime leaves the durable frame entry open for the next power-on
      if (this.#frames.get(frame.value) === observation) {
        this.#frames.delete(frame.value)
        this.#publish()
      }
      if (observation.lease.signal.aborted) return
      if (signal.aborted) this.#log?.info("frame_interrupted", { frame: frame.value, ...(run === undefined ? {} : { run }) })
      else this.#log?.fault("frame_failed", { frame: frame.value, hint: error instanceof Error ? error.message : String(error), ...(run === undefined ? {} : { run }) })
    } finally {
      observation.driving = false
    }
  }

  /** THE RETURN CYCLE: the wall's word — the watchdog fact — stands on the
   * frame's line, and one tool-less cycle runs from it: a call-free output
   * there is the frame's return, its words the deliverable; an output that
   * calls anyway is refused slot by slot and the wall stands again as the
   * terminal. The market's forced final answer (smolagents'
   * provide_final_answer after max_steps, OpenHands' summarizing turn):
   * nine children once called tools on a tool-less last cycle and returned
   * nothing, one of them refusing the report it had written into a store.
   * A frame already terminal when the wall came returns as it stood. */
  async #exhaust(observation: FrameObservation, wall: Wall, run?: number): Promise<void> {
    const { frame, signal } = observation
    const word = this.#transition.exhaustAt(observation.head, wall)
    this.#log?.warn("frame_exhausted", { frame: frame.value, value: word.value, exhausted: wall.exhausted, ...(run === undefined ? {} : { run }) })
    if (word.equals(observation.head)) {
      this.#finish(observation, word, run)
      return
    }
    observation.head = word
    this.#publish()
    let result: StepResult
    try {
      result = await this.#transition.stepAt(word, { signal, observe: false })
      signal.throwIfAborted()
    } catch (error) {
      if (signal.aborted) throw error
      const terminal = this.#transition.trapAt(word, error instanceof ProcessorFault ? error : new ProcessorFault("processor_failed", "the forked processor cycle failed", { cause: error }))
      this.#log?.fault("frame_trapped", { frame: frame.value, value: terminal.value, ...(run === undefined ? {} : { run }) })
      this.#finish(observation, terminal, run)
      return
    }
    observation.head = result.head
    this.#publish()
    const returned = this.#transition.returnedAt(result.head, frame)
    this.#finish(observation, returned ?? this.#transition.exhaustAt(result.head, wall), run)
  }

  #finish(observation: FrameObservation, childHead: Address, run?: number): void {
    if (this.#frames.get(observation.frame.value) !== observation) return
    this.#close(observation, run)
    this.#log?.info("frame_completed", { frame: observation.frame.value, head: childHead.value, ...(run === undefined ? {} : { run }) })
    this.#return(observation.frame, childHead)
    this.#publish()
  }

  /** THE CLOSURE: a frame leaves the live set with its lease revoked and
   * its open slots out of the registry, so a late answer finds no owner
   * and is abandoned; every descendant closes the same way, by this
   * frame's terminal. */
  #close(observation: FrameObservation, run?: number): void {
    this.#frames.delete(observation.frame.value)
    for (const [key, owner] of [...this.#slots]) if (owner === observation) this.#slots.delete(key)
    observation.lease.abort(new DOMException("frame closed", "AbortError"))
    for (const held of [...this.#frames.values()]) {
      if (this.#transition.callerAt(held.frame)?.equals(observation.frame) !== true) continue
      this.#close(held, run)
      this.#log?.info("frame_closed", { frame: held.frame.value, by: observation.frame.value, ...(run === undefined ? {} : { run }) })
    }
  }

  #trap(error: unknown, signal?: AbortSignal, run?: number): never {
    if (this.#interrupted(error, signal)) throw error
    const fault = error instanceof ProcessorFault
      ? error
      : new ProcessorFault("processor_failed", "the processor cycle failed", { cause: error })
    this.#transition.commit(this.#transition.trapAt(this.#transition.snapshot(), fault))
    this.#log?.fault("run_trapped", this.#state({ code: fault.code, hint: fault.message, ...(run === undefined ? {} : { run }) }))
    throw fault
  }

  #interrupted(error: unknown, signal?: AbortSignal): boolean {
    return signal?.aborted === true || (error instanceof DOMException && error.name === "AbortError")
  }

  #state(fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    return { ...fields, head: this.#transition.snapshot().value }
  }

  #publish(): void {
    for (const listener of this.#listeners) {
      try {
        listener()
      } catch {
        /* observers do not participate in scheduling */
      }
    }
  }
}
