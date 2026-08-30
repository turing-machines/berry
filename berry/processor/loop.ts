import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { Registers } from "./compile.ts"
import { ProcessorFault } from "./fault.ts"
import type { ProcessorFrameState, ProcessorProjection, RunResult, StepResult } from "./processor.ts"
import type { LogPort, ToolPort, ToolRequest } from "./port.ts"

type Settlement = Readonly<{ commit(): void; abandon(): void }>
type HeadSettlement = Settlement & Readonly<{ head: Address }>
type Answer = Settlement & Readonly<{ content: Content }>
type FrameObservation = {
  frame: Address
  head: Address
  state: ProcessorFrameState["state"]
  value?: Address
}

export type LoopOptions = Readonly<{
  memory: Memory
  tools: ToolPort
  transition: Readonly<{
    /** Service the door's staged words at the instruction boundary: called
     * before each top-level cycle's snapshot so absorbed words compile into
     * that cycle instead of superseding it. */
    absorb?(): void
    commit(head: Address): void
    exhaustAt(head: Address, maxSteps: number): Address
    fork(request: ToolRequest): Address
    /** True for a call whose recorded arguments said future: the slot is
     * answered at once with the frame's name and the child runs detached. */
    futureOf(request: ToolRequest): boolean
    haltedAt(head: Address): boolean
    joinAt(head: Address, requests: readonly ToolRequest[], answers: readonly Content[]): Address
    registersAt(head: Address): Registers
    /** The standing head of a frame's recorded branch — the marker itself
     * for fresh work, the branch tip when the record already holds a cut
     * settle's children (stage-2 revival: the record owns a frame's life). */
    resumeAt(frame: Address): Address
    returnedAt(head: Address, frame: Address): Address | undefined
    snapshot(): Address
    stepAt(head: Address, options?: Readonly<{ signal?: AbortSignal; observe?: boolean; isCurrent?: () => boolean }>): Promise<StepResult>
    trapAt(head: Address, fault: ProcessorFault): Address
  }>
  /** The processor's lifetime signal: a detached future drive lives on it,
   * never on one run — an interrupt tears the foreground alone. */
  lifetime?: () => AbortSignal
  log?: LogPort
}>

/** Processor control loop: schedule graph-named spaces, await peripherals,
 * and expose their live read aperture. Durable semantics remain in the
 * transition and every join remains slot-deterministic. */
export class Loop {
  readonly #memory: Memory
  readonly #tools: ToolPort
  readonly #transition: LoopOptions["transition"]
  readonly #log: LogPort | undefined
  readonly #listeners = new Set<() => void>()
  readonly #frames = new Map<string, FrameObservation>()
  readonly #lifetime: (() => AbortSignal) | undefined
  #settling = false
  #deliver: ((content: Content) => void) | undefined
  readonly #undelivered: Content[] = []

  constructor(options: LoopOptions) {
    this.#memory = options.memory
    this.#tools = options.tools
    this.#transition = options.transition
    this.#lifetime = options.lifetime
    this.#log = options.log
  }

  /** THE RETURN DOOR: a detached frame's return leaves the loop as one
   * machine-side word; the connected door records it at a cycle boundary.
   * Words spoken before the door stands are held, never lost. */
  returns(door: (content: Content) => void): void {
    if (this.#deliver !== undefined) throw new Error("the return door is already connected")
    this.#deliver = door
    for (const content of this.#undelivered.splice(0)) door(content)
  }

  projection(): ProcessorProjection {
    const heads = Address.unique([
      this.#transition.snapshot(),
      ...[...this.#frames.values()].map((observation) => observation.value ?? observation.head),
    ])
    const states = new Map<string, ProcessorFrameState["state"]>()
    const rank = (state: ProcessorFrameState["state"]): number => state === "current" ? 3 : state === "suspended" ? 2 : 1
    const admit = (frame: Address, state: ProcessorFrameState["state"]): void => {
      const prior = states.get(frame.value)
      if (prior === undefined || rank(state) > rank(prior)) states.set(frame.value, state)
    }
    for (const observation of this.#frames.values()) {
      if (observation.state === "returned") {
        admit(observation.frame, "returned")
        continue
      }
      let cursor = this.#transition.registersAt(observation.head).frame
      let leaf = true
      while (cursor !== undefined) {
        admit(cursor, observation.state === "current" && leaf ? "current" : "suspended")
        const block = this.#memory.get(cursor)
        cursor = block?.body.kind === "output" ? block.body.frame : undefined
        leaf = false
      }
    }
    return {
      heads: Object.freeze(heads),
      frames: Object.freeze([...states].map(([frame, state]) => ({ frame: Address.parse(frame), state }))),
    }
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** True while the top-level run stands inside a fork-join settle: no
   * model completion is in flight, so there is nothing to supersede —
   * the door stages a word instead of tearing the settling work. */
  get settling(): boolean {
    return this.#settling
  }

  async run(maxSteps: number, signal?: AbortSignal, run?: number): Promise<RunResult> {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) throw new Error("maxSteps must be a non-negative integer")
    let steps = 0
    this.#log?.info("run_started", this.#state({ maxSteps, ...(run === undefined ? {} : { run }) }))
    while (steps < maxSteps) {
      let result: StepResult
      this.#transition.absorb?.()
      this.#log?.trace("cycle_started", this.#state({ step: steps + 1, ...(run === undefined ? {} : { run }) }))
      const cycle = this.#transition.snapshot()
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
        this.#settling = true
        try {
          const settlement = await this.#settle(result.head, result.requests, maxSteps, signal, run, steps)
          signal?.throwIfAborted()
          if (!this.#transition.snapshot().equals(result.head)) {
            settlement.abandon()
            throw new DOMException("cycle superseded", "AbortError")
          }
          this.#transition.commit(settlement.head)
          settlement.commit()
        } catch (error) {
          this.#trap(error, signal, run)
        } finally {
          this.#settling = false
        }
      }
      if (result.halted) {
        this.#log?.info("run_completed", this.#state({ steps, halted: true, ...(run === undefined ? {} : { run }) }))
        return { head: this.#transition.snapshot(), halted: true, steps }
      }
    }
    const head = this.#transition.exhaustAt(this.#transition.snapshot(), maxSteps)
    this.#transition.commit(head)
    this.#log?.warn("run_exhausted", this.#state({ steps, maxSteps, ...(run === undefined ? {} : { run }) }))
    return { head, halted: this.#transition.haltedAt(head), steps }
  }

  /** One recorded bundle is one finite fork and one ordered join. */
  async #settle(head: Address, requests: readonly ToolRequest[], maxSteps: number, signal?: AbortSignal, run?: number, step?: number): Promise<HeadSettlement> {
    const completed: Answer[] = []
    let accepting = true
    const fields = { ...(step === undefined ? {} : { step }), tools: requests.map((request) => request.tool), ...(run === undefined ? {} : { run }) }
    const frame = this.#transition.registersAt(head).frame
    const snapshot = (data: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
      const current = this.#stateAt(head, data)
      return frame === undefined ? current : { ...current, frame: frame.value }
    }
    const started = snapshot(fields)
    this.#log?.info("tools_started", started)
    try {
      const answers = await Promise.all(requests.map(async (request): Promise<Answer> => {
        const answer = request.tool === "call"
          ? this.#transition.futureOf(request)
            ? this.#future(request, maxSteps, run)
            : await this.#frame(request, maxSteps, signal, run)
          : await this.#tools.answer(request, signal)
        if (accepting) completed.push(answer)
        else answer.abandon()
        return answer
      }))
      signal?.throwIfAborted()
      const joined = this.#transition.joinAt(head, requests, answers.map((answer) => answer.content))
      const prepared = this.#stateAt(joined, fields)
      this.#log?.trace("tools_prepared", prepared)
      let settled = false
      return {
        head: joined,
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
      accepting = false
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

  async #frame(request: ToolRequest, maxSteps: number, signal?: AbortSignal, run?: number): Promise<Answer> {
    const frame = this.#transition.fork(request)
    // the frame's branch may already stand in the record (a power cut tore
    // the settle) — resume from its recorded tip; a fresh marker answers itself
    let head = this.#transition.resumeAt(frame)
    const observation: FrameObservation = { frame, head, state: "current" }
    this.#frames.set(frame.value, observation)
    this.#publish()
    const settlements: Settlement[] = []
    let settled = false
    const answer = (value: Address): Answer => ({
      content: [{ kind: "json", value: { ok: true } }, { kind: "block", block: value }],
      commit: () => {
        if (settled) return
        settled = true
        for (const held of settlements) held.commit()
        this.#frames.delete(frame.value)
        this.#publish()
      },
      abandon: () => {
        if (settled) return
        settled = true
        for (const held of settlements) held.abandon()
        this.#frames.delete(frame.value)
        this.#publish()
      },
    })
    const returned = (value: Address): Answer => {
      observation.state = "returned"
      observation.value = value
      this.#publish()
      return answer(value)
    }
    this.#log?.info("frame_started", { output: request.output.value, at: request.at, frame: frame.value, ...(run === undefined ? {} : { run }) })
    try {
      for (let steps = 0; steps < maxSteps; steps += 1) {
        const standing = this.#transition.returnedAt(head, frame)
        if (standing !== undefined) {
          this.#log?.info("frame_completed", { output: request.output.value, at: request.at, frame: frame.value, value: standing.value, steps, ...(run === undefined ? {} : { run }) })
          return returned(standing)
        }
        let result: StepResult
        try {
          result = await this.#transition.stepAt(head, { ...(signal === undefined ? {} : { signal }), observe: false })
          head = result.head
          observation.head = head
          this.#publish()
        } catch (error) {
          if (signal?.aborted === true) throw error
          const terminal = this.#transition.trapAt(head, error instanceof ProcessorFault ? error : new ProcessorFault("processor_failed", "the forked processor cycle failed", { cause: error }))
          head = terminal
          observation.head = head
          this.#log?.fault("frame_trapped", { output: request.output.value, at: request.at, frame: frame.value, value: terminal.value, steps: steps + 1, ...(run === undefined ? {} : { run }) })
          return returned(terminal)
        }
        if (result.requests !== undefined) {
          observation.state = result.requests.some((held) => held.tool === "call") ? "suspended" : "current"
          this.#publish()
          const settlement = await this.#settle(head, result.requests, maxSteps, signal, run, steps + 1)
          settlements.push(settlement)
          head = settlement.head
          observation.head = head
          observation.state = "current"
          this.#publish()
        }
        const delivered = this.#transition.returnedAt(head, frame)
        if (delivered !== undefined) {
          this.#log?.info("frame_completed", { output: request.output.value, at: request.at, frame: frame.value, value: delivered.value, steps: steps + 1, ...(run === undefined ? {} : { run }) })
          return returned(delivered)
        }
      }
      const terminal = this.#transition.exhaustAt(head, maxSteps)
      observation.head = terminal
      this.#log?.warn("frame_exhausted", { output: request.output.value, at: request.at, frame: frame.value, value: terminal.value, maxSteps, ...(run === undefined ? {} : { run }) })
      return returned(terminal)
    } catch (error) {
      for (const held of settlements) held.abandon()
      this.#frames.delete(frame.value)
      this.#publish()
      if (signal?.aborted === true) this.#log?.info("frame_interrupted", { output: request.output.value, at: request.at, frame: frame.value, ...(run === undefined ? {} : { run }) })
      else this.#log?.fault("frame_failed", { output: request.output.value, at: request.at, frame: frame.value, hint: error instanceof Error ? error.message : String(error), ...(run === undefined ? {} : { run }) })
      throw error
    }
  }

  /** THE FUTURE (Baker–Hewitt 1977): the slot is answered at once with the
   * frame's name — the future — while the child runs detached on the
   * processor lifetime, never the run: an interrupt tears the foreground
   * alone, and the child's budget is its one bound. The drive starts only
   * when the settle COMMITS: an abandoned settle leaves the recorded
   * marker for the re-settle to resume (stage-2 law). */
  #future(request: ToolRequest, maxSteps: number, run?: number): Answer {
    const frame = this.#transition.fork(request)
    let settled = false
    return {
      content: [
        { kind: "json", value: { ok: true, frame: frame.value } },
        { kind: "block", block: frame },
      ],
      commit: () => {
        if (settled) return
        settled = true
        this.revive(frame, maxSteps, run)
      },
      abandon: () => { settled = true },
    }
  }

  /** Start (or resume) one detached frame drive — power-on revival and a
   * committed future share this one entrance; a frame already driving is
   * never doubled. */
  revive(frame: Address, maxSteps: number, run?: number): void {
    if (this.#frames.has(frame.value)) return
    void this.#drive(frame, maxSteps, this.#lifetime?.(), run)
  }

  /** One detached drive: the frame steps to its return on its own, nested
   * settles commit as they land (the frame owns its sub-work — no caller
   * will commit them later), and the return leaves as one machine-side
   * word through the return door. Every end is a return: a trap or an
   * exhausted budget returns its terminal Block (a terminal child is
   * itself a value). */
  async #drive(frame: Address, maxSteps: number, signal?: AbortSignal, run?: number): Promise<void> {
    let head = this.#transition.resumeAt(frame)
    const observation: FrameObservation = { frame, head, state: "current" }
    this.#frames.set(frame.value, observation)
    this.#publish()
    const finish = (value: Address): void => {
      this.#frames.delete(frame.value)
      this.#publish()
      this.#log?.info("future_returned", { frame: frame.value, value: value.value, ...(run === undefined ? {} : { run }) })
      this.deliverReturn(frame, value)
    }
    try {
      for (let steps = 0; steps < maxSteps; steps += 1) {
        const standing = this.#transition.returnedAt(head, frame)
        if (standing !== undefined) {
          finish(standing)
          return
        }
        let result: StepResult
        try {
          result = await this.#transition.stepAt(head, { ...(signal === undefined ? {} : { signal }), observe: false })
          head = result.head
          observation.head = head
          this.#publish()
        } catch (error) {
          if (signal?.aborted === true) throw error
          const terminal = this.#transition.trapAt(head, error instanceof ProcessorFault ? error : new ProcessorFault("processor_failed", "the forked processor cycle failed", { cause: error }))
          this.#log?.fault("future_trapped", { frame: frame.value, value: terminal.value, ...(run === undefined ? {} : { run }) })
          finish(terminal)
          return
        }
        if (result.requests !== undefined) {
          observation.state = result.requests.some((held) => held.tool === "call") ? "suspended" : "current"
          this.#publish()
          const settlement = await this.#settle(head, result.requests, maxSteps, signal, run, steps + 1)
          settlement.commit()
          head = settlement.head
          observation.head = head
          observation.state = "current"
          this.#publish()
        }
        const delivered = this.#transition.returnedAt(head, frame)
        if (delivered !== undefined) {
          finish(delivered)
          return
        }
      }
      const terminal = this.#transition.exhaustAt(head, maxSteps)
      this.#log?.warn("future_exhausted", { frame: frame.value, value: terminal.value, maxSteps, ...(run === undefined ? {} : { run }) })
      finish(terminal)
    } catch (error) {
      // a torn lifetime ends the drive without a word: the record still
      // holds the frame alive and the next power-on resumes it
      this.#frames.delete(frame.value)
      this.#publish()
      if (signal?.aborted === true) this.#log?.info("future_interrupted", { frame: frame.value, ...(run === undefined ? {} : { run }) })
      else this.#log?.fault("future_failed", { frame: frame.value, hint: error instanceof Error ? error.message : String(error), ...(run === undefined ? {} : { run }) })
    }
  }

  /** ONE SPELLING of the return word: the frame, its returned value, and
   * both as typed edges — recorded at a cycle boundary by the door. */
  deliverReturn(frame: Address, value: Address): void {
    const content: Content = [
      { kind: "json", value: { frame: frame.value, returned: value.value } },
      { kind: "block", block: value },
      { kind: "block", block: frame },
    ]
    if (this.#deliver === undefined) this.#undelivered.push(content)
    else this.#deliver(content)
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
    return this.#stateAt(this.#transition.snapshot(), fields)
  }

  #stateAt(head: Address, fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const registers = this.#transition.registersAt(head)
    return {
      ...fields,
      head: registers.head.value,
      base: registers.base.value,
      ...(registers.frame === undefined ? {} : { frame: registers.frame.value }),
    }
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
