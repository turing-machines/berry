import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import { valueContent } from "../memory/block.ts"
import { ProcessorFault } from "./fault.ts"
import type { ProcessorFrameState, ProcessorProjection, RunResult, StepResult } from "./processor.ts"
import type { LogPort, ToolPort, ToolRequest } from "./port.ts"

/** One live frame: its recorded identity, the tip of its line, and the
 * landing that hands its returned value to the slot it answers. A frame
 * leaves this map the moment it returns — returned-ness lives in the
 * record, never here. */
type FrameObservation = {
  frame: Address
  head: Address
  outstanding: number
  budget: number
  land: (value: Address) => void
}

export type LoopOptions = Readonly<{
  tools: ToolPort
  transition: Readonly<{
    /** Service the door's staged words at the instruction boundary. */
    absorb?(): void
    commit(head: Address): void
    exhaustAt(head: Address, maxSteps: number): Address
    fork(request: ToolRequest): Address
    haltedAt(head: Address): boolean
    /** Append one slot's result on the line whose tip stands — THE LANDING:
     * results arrive in completion order, the slot identity rides `at`. */
    land(request: ToolRequest, tip: Address, content: Content): Address
    /** The unanswered external slots of the trailing request at this tip —
     * the revival read: a line whose slots died with a host re-detaches
     * them instead of stepping past open work. `resting` is true when no
     * word stands above the open work — nothing new to think about, the
     * landings own the continuation. Empty when the tip IS the request
     * (the step road re-dispatches it whole). */
    openAt(tip: Address): Readonly<{ requests: readonly ToolRequest[]; resting: boolean }>
    resumeAt(frame: Address): Address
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
 * THE UNIFORM FORM (the operator's resolution, 2026-08-30): every external
 * slot of a bundle — tool and call alike — runs detached; its result LANDS
 * on its line when it completes, quietly, in arrival order; only the
 * bundle's LAST landing wakes the line's continuation. Nothing blocks and
 * nothing suspends: a parent between its request and its join is simply
 * wakeable — by the last landing, or by any word. There is no settle to
 * tear, so a word never kills work and needs no staging.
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
  #wake: (() => void) | undefined

  constructor(options: LoopOptions) {
    this.#tools = options.tools
    this.#transition = options.transition
    this.#lifetime = options.lifetime
    this.#log = options.log
  }

  /** THE WAKE DOOR: the top line's join completed while no run stood — the
   * connected door begins the continuation pass. */
  wake(door: () => void): void {
    if (this.#wake !== undefined) throw new Error("the wake door is already connected")
    this.#wake = door
  }

  /** No open slots and no live frames: the machine's work is at rest. */
  get quiet(): boolean {
    return this.#open.size === 0 && this.#frames.size === 0
  }

  /** Rest until a CONTINUATION-worthy moment: the top line's join lands,
   * or the machine turns quiet. A mid-join landing is deliberately not
   * one — the law is "only the last landing wakes", and a request buried
   * under an answered word rests exactly like a trailing one (a machine
   * once spoke a pass per landing, narrating every researcher's return). */
  awaitContinuation(signal: AbortSignal): Promise<void> {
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
      else if (this.quiet) woken()
    })
  }

  #continue(): void {
    for (const woken of [...this.#rests]) woken()
  }

  projection(): ProcessorProjection {
    return {
      heads: Object.freeze(Address.unique([
        this.#transition.snapshot(),
        ...[...this.#frames.values()].map((observation) => observation.head),
      ])),
      frames: Object.freeze([...this.#frames.values()].map((observation): ProcessorFrameState => ({ frame: observation.frame, state: "current" }))),
    }
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async run(maxSteps: number, signal?: AbortSignal, run?: number): Promise<RunResult> {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    let steps = 0
    this.#log?.info("run_started", this.#state({ maxSteps, ...(run === undefined ? {} : { run }) }))
    this.#running = true
    try {
      while (steps < maxSteps) {
        this.#transition.absorb?.()
        this.#drain()
        // revival at the line's tip: slots a dead host left unanswered are
        // re-detached instead of stepped past; with no word above the open
        // work the run rests — the landings own the continuation
        const open = this.#transition.openAt(this.#transition.snapshot())
        const missing = open.requests.filter((request) => !(this.#open.get(request.output.value)?.has(request.at) ?? false))
        for (const request of missing) this.#track(request)
        for (const request of missing) this.#slot(request, (content) => this.#landTop(request, content), maxSteps, run)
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
        if (result.requests !== undefined) {
          this.#detachTop(result.requests, maxSteps, run)
          this.#log?.info("run_detached", this.#state({ steps, slots: result.requests.length, ...(run === undefined ? {} : { run }) }))
          return { head: this.#transition.snapshot(), halted: false, steps }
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
      this.#drain()
    }
  }

  #detachTop(requests: readonly ToolRequest[], maxSteps: number, run?: number): void {
    for (const held of requests) this.#track(held)
    for (const held of requests) this.#slot(held, (content) => this.#landTop(held, content), maxSteps, run)
  }

  #track(request: ToolRequest): void {
    const held = this.#open.get(request.output.value) ?? new Set<number>()
    held.add(request.at)
    this.#open.set(request.output.value, held)
  }

  /** One slot's service — tool or child frame, one spelling. */
  #slot(request: ToolRequest, land: (content: Content) => void, maxSteps: number, run?: number): void {
    if (request.tool === "call") {
      this.#spawnFrame(request, (value) => land(valueContent(value)), maxSteps, run)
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
      // and the next power-on re-detaches it; any other tear is the port's
      // own failure, and the slot answers it: the record never shows an
      // open slot nobody serves
      if (lifetime?.aborted === true) return
      land([{ kind: "json", value: { ok: false, error: { code: "tool_failed", message: error instanceof Error ? error.message : "tool failed" } } }])
    }
  }

  /** A top landing: append on the durable line at a cycle boundary; the
   * bundle's last landing wakes an idle machine — quiet otherwise. */
  #landTop(request: ToolRequest, content: Content): void {
    const settle = (): void => {
      const head = this.#transition.land(request, this.#transition.snapshot(), content)
      this.#transition.commit(head)
      const held = this.#open.get(request.output.value)
      held?.delete(request.at)
      if (held !== undefined && held.size === 0) {
        this.#open.delete(request.output.value)
        this.#log?.info("join_landed", { request: request.output.value })
        this.#continue()
        if (!this.#running) this.#wake?.()
      }
      this.#publish()
    }
    if (this.#running) this.#landings.push(settle)
    else settle()
  }

  #drain(): void {
    for (const settle of this.#landings.splice(0)) settle()
  }

  #spawnFrame(request: ToolRequest, land: (value: Address) => void, maxSteps: number, run?: number): void {
    const frame = this.#transition.fork(request)
    if (this.#frames.has(frame.value)) return
    const observation: FrameObservation = { frame, head: this.#transition.resumeAt(frame), outstanding: 0, budget: maxSteps, land }
    this.#frames.set(frame.value, observation)
    this.#publish()
    this.#log?.info("frame_started", { output: request.output.value, at: request.at, frame: frame.value, ...(run === undefined ? {} : { run }) })
    void this.#drive(observation, run)
  }

  /** One drive leg: step the frame until it returns or detaches its own
   * slots; a detached frame rests until its last landing resumes it.
   * Every end is a return — a trap or an exhausted budget returns its
   * terminal Block (a terminal child is itself a value). */
  async #drive(observation: FrameObservation, run?: number): Promise<void> {
    const { frame } = observation
    const signal = this.#lifetime?.()
    try {
      const open = this.#transition.openAt(observation.head)
      if (open.requests.length > 0) {
        this.#detachFrame(observation, open.requests, run)
        return
      }
      for (let steps = 0; steps < observation.budget; steps += 1) {
        const standing = this.#transition.returnedAt(observation.head, frame)
        if (standing !== undefined) {
          this.#finish(observation, standing, run)
          return
        }
        let result: StepResult
        try {
          result = await this.#transition.stepAt(observation.head, { ...(signal === undefined ? {} : { signal }), observe: false })
        } catch (error) {
          if (signal?.aborted === true) throw error
          const terminal = this.#transition.trapAt(observation.head, error instanceof ProcessorFault ? error : new ProcessorFault("processor_failed", "the forked processor cycle failed", { cause: error }))
          this.#log?.fault("frame_trapped", { frame: frame.value, value: terminal.value, ...(run === undefined ? {} : { run }) })
          this.#finish(observation, terminal, run)
          return
        }
        observation.head = result.head
        this.#publish()
        if (result.requests !== undefined) {
          this.#detachFrame(observation, result.requests, run)
          return
        }
        const delivered = this.#transition.returnedAt(observation.head, frame)
        if (delivered !== undefined) {
          this.#finish(observation, delivered, run)
          return
        }
      }
      const terminal = this.#transition.exhaustAt(observation.head, observation.budget)
      this.#log?.warn("frame_exhausted", { frame: frame.value, value: terminal.value, ...(run === undefined ? {} : { run }) })
      this.#finish(observation, terminal, run)
    } catch (error) {
      // a torn lifetime is suspension: the record keeps the frame alive
      // and the next power-on resumes it from its recorded tip
      this.#frames.delete(frame.value)
      this.#publish()
      if (signal?.aborted === true) this.#log?.info("frame_interrupted", { frame: frame.value, ...(run === undefined ? {} : { run }) })
      else this.#log?.fault("frame_failed", { frame: frame.value, hint: error instanceof Error ? error.message : String(error), ...(run === undefined ? {} : { run }) })
    }
  }

  #detachFrame(observation: FrameObservation, requests: readonly ToolRequest[], run?: number): void {
    observation.outstanding = requests.length
    this.#publish()
    for (const request of requests) {
      this.#slot(request, (content) => this.#landFrame(observation, request, content), observation.budget, run)
    }
  }

  /** A frame landing: the frame has no pass in flight while its slots run,
   * so the result appends at once; the last landing resumes the drive. */
  #landFrame(observation: FrameObservation, request: ToolRequest, content: Content): void {
    if (!this.#frames.has(observation.frame.value)) return
    observation.head = this.#transition.land(request, observation.head, content)
    observation.outstanding -= 1
    this.#publish()
    if (observation.outstanding <= 0) void this.#drive(observation)
  }

  #finish(observation: FrameObservation, value: Address, run?: number): void {
    this.#frames.delete(observation.frame.value)
    this.#log?.info("frame_completed", { frame: observation.frame.value, value: value.value, ...(run === undefined ? {} : { run }) })
    observation.land(value)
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
