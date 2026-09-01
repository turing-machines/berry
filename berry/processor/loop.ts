import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import { faultContent, valueContent } from "../memory/block.ts"
import { ProcessorFault } from "./fault.ts"
import type { RunResult, StepResult } from "./processor.ts"
import type { LogPort, ToolPort, ToolRequest } from "./port.ts"

/** The landings owed at a boundary run in arrival order and once. */
const drain = (landings: Array<() => void>): void => {
  for (const settle of landings.splice(0)) settle()
}

/** One live frame and the head currently selected for its line. No
 * future/callback/caller copy is identity: every relation is read from the
 * frame entry the receipt names and the child head carried by the return. */
type FrameObservation = {
  frame: Address
  head: Address
  outstanding: number
  /** One patience wall for the frame's whole life. A wake resumes what
   * remains; it never mints a fresh budget. */
  limit: number
  remaining: number
  landings: Array<() => void>
  driving: boolean
}

export type LoopOptions = Readonly<{
  tools: ToolPort
  transition: Readonly<{
    /** Service the door's staged words at the instruction boundary. */
    absorb?(): void
    callerAt(frame: Address): Address | undefined
    commit(head: Address): void
    exhaustAt(head: Address, maxSteps: number): Address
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
    stepAt(head: Address, options?: Readonly<{ signal?: AbortSignal; observe?: boolean; isCurrent?: () => boolean }>): Promise<StepResult>
    trapAt(head: Address, fault: ProcessorFault): Address
  }>
  /** Slot service lives on the processor lifetime, never on one run: an
   * interrupt tears the foreground pass alone. */
  lifetime?: () => AbortSignal
  log?: LogPort
}>

/**
 * THE RECEIPT FORM (the operator's resolution, 2026-08-30, evening): a
 * `call` is an ordinary tool — its slot answers AT ONCE with a receipt
 * naming the forked frame (the frame entry's address, the one identity),
 * so a bundle of calls completes like any tool bundle and the model
 * speaks over the receipts. The frame's RETURN is a later block on the
 * caller's line carrying the child head — and EVERY return wakes the
 * caller: the model supervises each arrival and may relaunch a broken
 * child. Tool slots still land by arrival and only their bundle's last
 * landing wakes. Nothing blocks and nothing suspends: a waiting line is
 * simply wakeable — by a landing, a return, or any word.
 */
export class Loop {
  readonly #tools: ToolPort
  readonly #transition: LoopOptions["transition"]
  readonly #log: LogPort | undefined
  readonly #listeners = new Set<() => void>()
  readonly #frames = new Map<string, FrameObservation>()
  /** the top line's open slots: request address → unanswered slot numbers */
  readonly #open = new Map<string, Set<number>>()
  /** top landings deferred while a pass runs — the cycle is the atom */
  readonly #landings: Array<() => void> = []
  readonly #rests = new Set<() => void>()
  readonly #lifetime: (() => AbortSignal) | undefined
  #running = false
  #continues = 0
  #wake: (() => void) | undefined

  constructor(options: LoopOptions) {
    this.#tools = options.tools
    this.#transition = options.transition
    this.#lifetime = options.lifetime
    this.#log = options.log
  }

  /** A new processor lifetime derives live work from the standing record.
   * Host-owned observations from the torn lifetime carry no authority into
   * it; open slots and frames will be adopted again by `run`. */
  restart(): void {
    this.#open.clear()
    this.#frames.clear()
    this.#landings.splice(0)
  }

  /** THE WAKE DOOR: a continuation-worthy result landed while no run stood;
   * the connected door begins the next pass. */
  wake(door: () => void): void {
    if (this.#wake !== undefined) throw new Error("the wake door is already connected")
    this.#wake = door
  }

  /** No open slots and no live frames: the machine's work is at rest. */
  get quiet(): boolean {
    return this.#open.size === 0 && this.#frames.size === 0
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
  awaitContinuation(signal: AbortSignal, seen?: number): Promise<void> {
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
      else if (this.quiet || (seen !== undefined && this.#continues !== seen)) woken()
    })
  }

  #continue(): void {
    this.#continues += 1
    for (const woken of [...this.#rests]) woken()
  }

  projection(): readonly Address[] {
    return Object.freeze(Address.unique([
      this.#transition.snapshot(),
      ...[...this.#frames.values()].map((observation) => observation.head),
    ]))
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async run(maxSteps: number, signal?: AbortSignal, run?: number, observeStep?: (spent: number) => void): Promise<RunResult> {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    let steps = 0
    this.#log?.info("run_started", this.#state({ maxSteps, ...(run === undefined ? {} : { run }) }))
    this.#running = true
    try {
      // Recovery is a read of the standing line, once per run. Fresh calls
      // are adopted directly by #slot; the map makes this scan idempotent.
      this.#transition.absorb?.()
      drain(this.#landings)
      for (const frame of this.#transition.framesAt(this.#transition.snapshot())) this.#adopt(frame, frame, maxSteps, run)
      while (steps < maxSteps) {
        this.#transition.absorb?.()
        drain(this.#landings)
        // revival at the line's tip: slots a dead host left unanswered are
        // serviced again instead of stepped past; with no word above the open
        // work the run rests — the landings own the continuation
        const open = this.#transition.openAt(this.#transition.snapshot())
        const missing = open.requests.filter((request) => !(this.#open.get(request.output.value)?.has(request.at) ?? false))
        this.#startTopSlots(missing, maxSteps, run)
        if (missing.length > 0) this.#log?.info("slots_revived", { slots: missing.length, ...(run === undefined ? {} : { run }) })
        if (open.requests.length > 0 && open.resting) {
          this.#log?.info("run_resting", this.#state({ steps, ...(run === undefined ? {} : { run }) }))
          return { head: this.#transition.snapshot(), halted: false, steps }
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
        // The observation is owed only when another cycle can use it. A task
        // that has already halted must not be restarted merely to hear that
        // its budget was nearly spent.
        if (!result.halted) observeStep?.(steps)
        if (result.requests !== undefined) {
          this.#startTopSlots(result.requests, maxSteps, run)
          drain(this.#landings) // receipts land here, at the cycle boundary
          const waiting = result.requests.some((held) => this.#open.get(held.output.value)?.has(held.at) ?? false)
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
      const head = this.#transition.exhaustAt(this.#transition.snapshot(), maxSteps)
      this.#transition.commit(head)
      this.#log?.warn("run_exhausted", this.#state({ steps, maxSteps, ...(run === undefined ? {} : { run }) }))
      return { head, halted: this.#transition.haltedAt(head), steps }
    } finally {
      this.#running = false
      drain(this.#landings)
    }
  }

  #startTopSlots(requests: readonly ToolRequest[], maxSteps: number, run?: number): void {
    for (const held of requests) this.#track(held)
    for (const held of requests) this.#slot(held, (content) => this.#landTop(held, content), maxSteps, run)
  }

  /** One return operation. The child head derives the source frame; caller
   * absence means the top line, otherwise the result lands on that frame's
   * line. There is no future id and no second completion channel. */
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
    if (parent === undefined) return
    parent.landings.push(() => {
      parent.head = this.#transition.returnAt(parent.head, childHead)
      this.#log?.info("return_landed", { frame: frame.value, head: childHead.value })
      this.#publish()
    })
    if (!parent.driving) void this.#drive(parent)
  }

  #track(request: ToolRequest): void {
    const held = this.#open.get(request.output.value) ?? new Set<number>()
    held.add(request.at)
    this.#open.set(request.output.value, held)
  }

  /** One slot's service. A tool starts concurrently and lands by arrival. A call is
   * an ordinary tool whose answer is the receipt: the frame forks and the
   * slot answers NOW, naming the frame entry — the frame's one identity;
   * the return rides `returns` later. */
  #slot(request: ToolRequest, land: (content: Content) => void, maxSteps: number, run?: number): void {
    if (request.tool === "call") {
      const frame = this.#transition.fork(request)
      this.#adopt(frame, frame, maxSteps, run)
      land(valueContent(frame))
      return
    }
    void this.#serve(request, land)
  }

  async #serve(request: ToolRequest, land: (content: Content) => void): Promise<void> {
    const lifetime = this.#lifetime?.()
    try {
      const answer = await this.#tools.answer(request, lifetime)
      answer.commit()
      land(answer.content)
    } catch (error) {
      // a torn lifetime is suspension — the slot stays open in the record
      // and the next power-on restarts it; any other tear is the port's
      // own failure, and the slot answers it: the record never shows an
      // open slot nobody serves
      if (lifetime?.aborted === true) return
      land(faultContent("tool_failed", error instanceof Error ? error.message : "tool failed"))
    }
  }

  /** A top landing: append on the durable line at a cycle boundary; the
   * bundle's last landing wakes an idle machine — quiet otherwise. */
  #landTop(request: ToolRequest, content: Content): void {
    const settle = (): void => {
      const head = this.#transition.land(request.output, request.at, this.#transition.snapshot(), content)
      this.#transition.commit(head)
      const held = this.#open.get(request.output.value)
      held?.delete(request.at)
      if (held !== undefined && held.size === 0) {
        this.#open.delete(request.output.value)
        this.#log?.info("join_landed", { request: request.output.value })
        this.#wakeIdle()
      }
      this.#publish()
    }
    this.#atBoundary(settle)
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
    this.#continue()
    this.#wake?.()
  }

  /** Fresh and restored frames take the same road. A restored frame starts
   * at its durable entry; no orphan descendant is searched or selected. */
  #adopt(frame: Address, head: Address, maxSteps: number, run?: number): void {
    if (this.#frames.has(frame.value)) return
    const observation: FrameObservation = {
      frame,
      head,
      outstanding: 0,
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
    const { frame } = observation
    const signal = this.#lifetime?.()
    try {
      drain(observation.landings)
      const open = this.#transition.openAt(observation.head)
      if (open.requests.length > 0) this.#startFrameSlots(observation, open.requests, run)
      while (observation.remaining > 0) {
        drain(observation.landings)
        if (observation.outstanding > 0) return // slots pending: the last landing resumes the drive
        const standing = this.#transition.returnedAt(observation.head, frame)
        if (standing !== undefined) {
          this.#finish(observation, standing, run)
          return
        }
        const before = observation.head
        let result: StepResult
        try {
          result = await this.#transition.stepAt(observation.head, { ...(signal === undefined ? {} : { signal }), observe: false })
          signal?.throwIfAborted() // the cycle fence: a torn lifetime stops the drive here, before anything lands
        } catch (error) {
          if (signal?.aborted === true) throw error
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
          this.#startFrameSlots(observation, result.requests, run)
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
      const terminal = this.#transition.exhaustAt(observation.head, observation.limit)
      this.#log?.warn("frame_exhausted", { frame: frame.value, value: terminal.value, ...(run === undefined ? {} : { run }) })
      this.#finish(observation, terminal, run)
    } catch (error) {
      // a torn lifetime leaves the durable frame entry open; the next power-on
      // retries the frame from that entry
      if (this.#frames.get(frame.value) === observation) {
        this.#frames.delete(frame.value)
        this.#publish()
      }
      if (signal?.aborted === true) this.#log?.info("frame_interrupted", { frame: frame.value, ...(run === undefined ? {} : { run }) })
      else this.#log?.fault("frame_failed", { frame: frame.value, hint: error instanceof Error ? error.message : String(error), ...(run === undefined ? {} : { run }) })
    } finally {
      observation.driving = false
    }
  }

  #startFrameSlots(observation: FrameObservation, requests: readonly ToolRequest[], run?: number): void {
    observation.outstanding = requests.length
    this.#publish()
    for (const request of requests) {
      this.#slot(request, (content) => this.#landFrame(observation, request, content), observation.limit, run)
    }
  }

  /** A frame's slot landing: the drive is parked while slots run, so the
   * result appends at once; the last landing resumes the drive. */
  #landFrame(observation: FrameObservation, request: ToolRequest, content: Content): void {
    if (this.#frames.get(observation.frame.value) !== observation) return
    observation.head = this.#transition.land(request.output, request.at, observation.head, content)
    observation.outstanding -= 1
    this.#publish()
    if (observation.outstanding <= 0 && !observation.driving) void this.#drive(observation)
  }

  #finish(observation: FrameObservation, childHead: Address, run?: number): void {
    if (this.#frames.get(observation.frame.value) !== observation) return
    this.#frames.delete(observation.frame.value)
    this.#log?.info("frame_completed", { frame: observation.frame.value, head: childHead.value, ...(run === undefined ? {} : { run }) })
    this.#return(observation.frame, childHead)
    this.#publish()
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
