import { errorMessage } from "../utils/errors.cjs"
import { observeSafely } from "../utils/observation.ts"
import type { Redactor } from "../utils/redact.ts"
import type { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Bundle } from "../memory/bundle.ts"
import type { Machine, RunResult, HostPublication, PublishedValue } from "../machine.ts"
import type { ToolInvocation } from "../processor/invocation.ts"
import type { Context } from "../model.ts"
import type { ExecutionTrace, InputContent } from "../processor/processor.ts"
import type { ProcessorStatus } from "../processor/execution.ts"
import { inputOptions, readEvent, type InputOptions } from "../processor/record.ts"
import { CANCELLED_BY_PERSON } from "../processor/session-view.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
export type { InputOptions, InputOrigin } from "../processor/record.ts"
export type { InputContent } from "../processor/processor.ts"
export type { HostEffect, HostPublication } from "../machine.ts"

export type WorldTrace =
  | Readonly<{ kind: "world.input"; head: string }>
  | Readonly<{ kind: "world.run.begin"; head: string }>
  | Readonly<{ kind: "world.run.end"; head: string; steps: number }>
  | Readonly<{ kind: "world.interrupt"; active: boolean; cause: "operator" }>
  | Readonly<{ kind: "world.fault"; reason: string }>

export type WorldOptions = Readonly<{
  maxSteps: number
  observe?: (event: WorldTrace) => void
  fault?: (error: unknown) => void
  /** The guard at the input door: a person's words and text attachments hold the marks of the secrets they carried. */
  redact?: Pick<Redactor, "text" | "bytes">
  /** The secret intake before the guard: a key the person pastes is stored and its place marked before their words are
   * recorded (world/secret-intake.ts); a key that cannot be stored refuses the message whole. */
  intake?: (content: InputContent) => Promise<InputContent>
}>


/** Owns outside input and cancellation around one active Machine run. */
export class World {
  readonly #machine: Machine
  readonly #maxSteps: number
  readonly #observe: ((event: WorldTrace) => void) | undefined
  readonly #fault: (error: unknown) => void
  readonly #redact: Pick<Redactor, "text" | "bytes"> | undefined
  readonly #intake: ((content: InputContent) => Promise<InputContent>) | undefined
  readonly #activity = new Set<(busy: boolean) => void>()
  #active: Readonly<{ controller: AbortController; result: Promise<RunResult> }> | undefined
  #wakeVersion = 0
  #rootRequested = false
  #failure: string | undefined
  #settling = 0
  #quiescent = false

  get quiescent(): boolean { return this.#quiescent }

  /** Synchronous admission barrier. No accepted work is cancelled or put in another queue. */
  quiesce(): boolean {
    if (this.#closed || this.busy) return false
    this.#quiescent = true
    return true
  }

  release(): void { this.#quiescent = false }

  #admit(): void {
    if (this.#closed) throw new Error("machine is closed")
    if (this.#quiescent) throw Object.assign(new Error("Berry is preparing to restart. Please try again shortly."), { code: "machine_updating" })
  }

  constructor(machine: Machine, options: WorldOptions) {
    if (!Number.isSafeInteger(options.maxSteps) || options.maxSteps <= 0) throw new Error("maxSteps must be a positive integer")
    this.#machine = machine
    this.#maxSteps = options.maxSteps
    this.#observe = observeSafely(options.observe)
    this.#fault = observeSafely(options.fault) ?? (() => undefined)
    this.#redact = options.redact
    this.#intake = options.intake
  }

  /** The person's own words pass the secret intake; the machine's inputs and words from outside (a letter's sender is
   * never the person) do not: an outsider never writes this machine's keys, and the guard still marks what they carry. */
  #intakeOf(metadata: InputOptions): ((content: InputContent) => Promise<InputContent>) | undefined {
    const person = metadata.source === undefined && (metadata.origin === undefined || metadata.origin.via === "call" || metadata.origin.from === "person")
    return person ? this.#intake : undefined
  }

  /** Text parts and text attachments through the guard; a picture or a document of another kind stands as given. */
  #guarded(content: InputContent): InputContent {
    const redact = this.#redact
    if (redact === undefined) return content
    return content.map(part => {
      if (part.kind === "text") { const text = redact.text(part.text); return text === part.text ? part : { ...part, text } }
      if (part.kind === "data" && "data" in part && (/^text\//.test(part.mediaType) || /^application\/(json|x-ndjson|xml|yaml|x-yaml|toml)$/.test(part.mediaType))) { const data = redact.bytes(part.data); return data === part.data ? part : { ...part, data } }
      return part
    })
  }

  get started(): boolean { return this.#machine.started }

  get head(): Address {
    return this.#machine.head
  }

  get busy(): boolean {
    return this.#active !== undefined || this.#settling > 0
  }

  get failure(): string | undefined { return this.#failure }

  get status(): ProcessorStatus {
    return this.#machine.status
  }

  trace(): ExecutionTrace {
    return this.#machine.trace()
  }

  compile(identity?: Address): Context {
    return this.#machine.compile(identity)
  }

  execution(identity?: Address) { return this.#machine.execution(identity) }
  observe(identity?: Address) { return this.#machine.observe(identity) }
  /** The root, then the live sessions; with `ended`, the ended ones after them, the latest ending first. */
  sessions(options: Readonly<{ ended?: boolean }> = {}) { return this.#machine.sessions(options) }
  /** The one view of the sessions, as the machine reads it for its models, its classifiers and its clients. */
  sessionsView(options: Readonly<{ ended?: boolean }> = {}) { return this.#machine.sessionsView(options) }
  /** The computation a head of the record belongs to. */
  identityOf(head: Address): Address { return this.#machine.identityOf(head) }
  working(identity?: Address) { return this.#machine.working(identity) }

  /** A session of its own: the run it asks for is the sessions', not the root's. */
  async launch(target: Address, argument: Address): Promise<Address> {
    this.#admit()
    const sessid = await this.#accepted(() => this.#machine.launch(target, argument), "sessions")
    return sessid
  }

  /** The address of a tool the machine offers by name. */
  tool(name: string): Address | undefined {
    return this.#machine.tool(name)
  }

  /** The machine's own invocations before the model's next generation: each tool runs and its result lands as the
   * machine's, with no generation between, and the model reads them all in its next window. The run is not resumed.
   * The answer says whether the last receipt was a failure: a step that could not be done stands in the window as
   * the failure it met, and what depended on it is the caller's to skip. */
  async settle(invocations: readonly Readonly<{ tool: Address; argument: Address }>[]): Promise<Readonly<{ head: Address; failed: boolean }>> {
    this.#admit()
    if (this.busy) throw new Error("cannot settle while the machine is running")
    return this.#accepted(async () => {
      let head = this.#machine.head
      let failed = false
      for (const { tool, argument } of invocations) {
        await this.#machine.invoke(tool, argument)
        head = await this.#machine.settle()
        failed = this.#failedResult(head)
      }
      return { head, failed }
    }, false)
  }

  /** Whether the event at the head is a result whose value is a failure, as the machine records a tool's failure. */
  #failedResult(head: Address): boolean {
    try {
      const event = readEvent({ get: (address: Address) => this.#machine.read(address) }, head)
      if (event.kind !== "result") return false
      const block = this.#machine.read(event.value)
      if (block === undefined) return false
      const value = decodeJson(block.data())
      return isJsonObject(value) && typeof value["error"] === "string"
    } catch { return false }
  }

  /** An explicit outside invocation, never fabricated operator speech. */
  async invoke(tool: Address, argument: Address): Promise<Address> {
    this.#admit()
    if (this.busy) throw new Error("cannot invoke while the machine is running")
    const head = await this.#accepted(() => this.#machine.invoke(tool, argument))
    return head
  }

  read(address: Address): Block | undefined {
    return this.#machine.read(address)
  }

  export(): Bundle {
    return this.#machine.export()
  }

  subscribe(listener: (head: Address) => void): () => void {
    return this.#machine.subscribe(listener)
  }

  subscribeActivity(listener: (busy: boolean) => void): () => void {
    this.#activity.add(listener)
    return () => this.#activity.delete(listener)
  }

  /** Input wakes the caller without cancelling its generation or children. */
  async input(content: InputContent): Promise<RunResult> {
    await this.accept(content)
    return this.resume()
  }

  /** Acceptance is the durable input event, independent of its subsequent execution. */
  async accept(given: InputContent, options: InputOptions = {}): Promise<Address> {
    this.#admit()
    const metadata = inputOptions(options)
    const intake = this.#intakeOf(metadata)
    // The intake awaits its store: the barrier is asked again after it, so no input slips past a quiesce begun meanwhile.
    const taken = intake === undefined ? given : await intake(given)
    if (intake !== undefined) this.#admit()
    const content = this.#guarded(taken)
    const head = await this.#accepted(() => this.#machine.input(content, metadata), metadata.wake !== false)
    this.#observe?.({ kind: "world.input", head: head.toString() })
    return head
  }

  async acceptTo(identity: Address, given: InputContent, options: InputOptions = {}): Promise<Address> {
    this.#admit()
    const metadata = inputOptions(options)
    const intake = this.#intakeOf(metadata)
    // The intake awaits its store: the barrier is asked again after it, so no input slips past a quiesce begun meanwhile.
    const taken = intake === undefined ? given : await intake(given)
    if (intake !== undefined) this.#admit()
    const content = this.#guarded(taken)
    // Words into a session wake that session: the run they ask for is the sessions' unless the root is the one addressed
    // (desktop 2026-09-17: the person's first words in a call woke a fresh root, which answered the background evidence).
    const delivered = await this.#accepted(() => this.#machine.inputTo(identity, content, metadata), metadata.wake === false ? false : identity.equals(this.#machine.registers.sessid) ? true : "sessions")
    this.#observe?.({ kind: "world.input", head: this.#machine.head.toString() })
    return delivered
  }

  /** Trusted host capability: derive evidence and an effect at the writer's
   * admission boundary, without introducing a second state owner. */
  async publish(via: string, derive: (head: Address) => HostPublication | undefined, invocation?: ToolInvocation, signal?: AbortSignal): Promise<PublishedValue | undefined> {
    this.#admit()
    return this.#accepted(() => this.#machine.publish(via, derive, invocation, signal), result => result?.active !== true ? false : result.toRoot === false ? "sessions" : true)
  }

  finish(identity: Address, value: Address, options: Readonly<{ resume?: boolean }> = {}): Promise<boolean> {
    return this.#ending(() => this.#machine.finish(identity, value), options)
  }

  complete(identity: Address, value: Address, options: Readonly<{ resume?: boolean }> = {}): Promise<boolean> {
    return this.#ending(() => this.#machine.complete(identity, value), options)
  }

  async #ending(end: () => Promise<boolean>, options: Readonly<{ resume?: boolean }> = {}): Promise<boolean> {
    this.#admit()
    this.#settling++
    this.#notifyActivity(true)
    try {
      const finished = await end()
      if (finished && options.resume !== false) void this.resumeSessions().catch(() => undefined)
      return finished
    } finally { this.#settling--; this.#notifyActivity(this.busy) }
  }

  /** Resume standing open work without fabricating an input event. */
  resume(): Promise<RunResult> {
    try { this.#admit() } catch (error) { return Promise.reject(error) }
    // An active run may be the sessions' alone; asked for the root, it drives the root too.
    if (this.#active !== undefined) { this.#wakeVersion++; this.#rootRequested = true; this.#machine.wake(); return this.#active.result }
    return this.#run()
  }

  /** The run a session's own launch or ending asks for: the sessions', with the root left as it stands. */
  resumeSessions(): Promise<RunResult> {
    this.#admit()
    if (this.#active !== undefined) { this.#wakeVersion++; return this.#active.result }
    return this.#run(true)
  }

  /** Interrupt a session: the one road for the person's Stop, for a task's and for a line's word. The chat line is
   * interrupted as it always was, its reply cut and the line resting until the next words, since a chat never ends;
   * any other session's work is cut and the session ends cancelled, by whoever asked, never with a result. */
  async interrupt(identity?: Address, cause: Readonly<{ by: string; reason?: string }> = { by: CANCELLED_BY_PERSON }): Promise<boolean> {
    if (identity !== undefined && !identity.equals(this.#machine.registers.sessid)) {
      const ended = await this.#ending(() => this.#machine.cancel(identity, cause))
      this.#observe?.({ kind: "world.interrupt", active: ended, cause: "operator" })
      return ended
    }
    const run = this.#active
    if (run === undefined) return false
    if (!this.#machine.sessions().slice(1).some(session => session.status !== "terminal")) {
      run.controller.abort(new DOMException("interrupted", "AbortError"))
      await run.result.catch(() => undefined)
      await this.#machine.interrupt()
      this.#observe?.({ kind: "world.interrupt", active: true, cause: "operator" })
      return true
    }
    const active = await this.#machine.interrupt()
    this.#observe?.({ kind: "world.interrupt", active, cause: "operator" })
    return active
  }

  #closed = false
  readonly #accepting = new Set<Promise<unknown>>()

  async #accepted<T>(action: () => Promise<T>, wake: boolean | "sessions" | ((result: T) => boolean | "sessions") = true): Promise<T> {
    this.#settling++
    this.#notifyActivity(true)
    let operation: Promise<T> | undefined
    try {
      const before = this.head
      operation = action()
      this.#accepting.add(operation)
      const result = await operation
      // Execution admission precedes the idle notification. A quiescence observer
      // cannot park accepted input in the gap between persistence and scheduling.
      const mode = this.head.equals(before) ? false : typeof wake === "function" ? wake(result) : wake
      if (mode === "sessions") void this.resumeSessions().catch(() => undefined)
      else if (mode) void this.resume().catch(() => undefined)
      return result
    }
    finally {
      if (operation) this.#accepting.delete(operation)
      this.#settling--
      this.#notifyActivity(this.busy)
    }
  }

  async shutdown(): Promise<void> {
    this.#closed = true
    const active = this.#active
    active?.controller.abort(new DOMException("machine shutdown", "AbortError"))
    await active?.result.catch(() => undefined)
    await Promise.allSettled(this.#accepting)
    await this.#machine.stop()
  }

  #run(sessionsOnly = false): Promise<RunResult> {
    this.#failure = undefined
    this.#rootRequested = !sessionsOnly
    const controller = new AbortController()
    const result = Promise.resolve().then(async () => {
      try {
        let result: RunResult, requested: number, steps = 0
        do {
          requested = this.#wakeVersion
          result = await this.#machine.run(this.#maxSteps, controller.signal, !this.#rootRequested)
          steps += result.steps
          // Admission can wake after Machine has left its scheduler but before
          // this shared run promise settles. Consume that request in this run.
        } while (!controller.signal.aborted && requested !== this.#wakeVersion)
        result = { ...result, steps }
        this.#observe?.({ kind: "world.run.end", head: result.head.toString(), steps: result.steps })
        return result
      } catch (error) {
        if (!controller.signal.aborted) {
          this.#failure = errorMessage(error)
          this.#observe?.({ kind: "world.fault", reason: errorMessage(error) })
          this.#fault(error)
        }
        throw error
      } finally {
        this.#active = undefined
        this.#notifyActivity(this.busy)
      }
    })
    this.#active = { controller, result }
    this.#notifyActivity(true)
    this.#observe?.({ kind: "world.run.begin", head: this.head.toString() })
    return result
  }

  #notifyActivity(busy: boolean): void {
    for (const listener of this.#activity) {
      try { listener(busy) } catch { /* observation cannot change lifecycle */ }
    }
  }
}
