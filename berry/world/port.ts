import { Address } from "../memory/address.ts"
import { Blob } from "../memory/blob.ts"
import { Block, type Content, type Provenance } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { Graph } from "../memory/graph.ts"
import { Payload } from "../memory/payload.ts"
import type { Machine } from "../machine.ts"
import type { LogPort } from "../processor/port.ts"
import type { LiveView, SessionNotice } from "./process.ts"
import type { PaneSession } from "./pane.ts"
import { FileGraph } from "./files.ts"

/** The face of the process-session subsystem that the door depends on. */
export type SessionsPort = Readonly<{
  connect(deliver: (notice: SessionNotice) => void): void
  restore(blocks: readonly Block[]): void
  heard(): void
  shutdown(): Promise<void>
  /** the live registry's projection — capability addresses live here alone */
  views(): readonly LiveView[]
  /** the pane relay: the drive side opens by minted token, the host
   * side by process behind the door's origin gate */
  paneByToken(token: string): PaneSession | undefined
  paneByProcess(process: string): PaneSession | undefined
}>

export type WorldOptions = Readonly<{
  maxSteps?: number
  fault?: (error: unknown) => void
  sessions?: SessionsPort
  files?: FileGraph
  log?: LogPort
}>

export type WorldMemoryEntry =
  | Readonly<{ kind: "block"; block: Block; size: number }>
  | Readonly<{ kind: "blob"; blob: Blob }>

/** The outside world's single door into one started language machine. */
export class World {
  readonly #machine: Machine
  readonly #maxSteps: number
  readonly #fault: (error: unknown) => void
  readonly #log: LogPort | undefined
  readonly #activity = new Set<() => void>()
  readonly #staged: { content: Content; wake: boolean; provenance: Provenance }[] = []
  #active: AbortController | undefined
  #tail: Promise<void> = Promise.resolve()
  #revision = 0
  #busy = false
  #direct = 0
  readonly #sessions: SessionsPort | undefined
  readonly #files: FileGraph

  constructor(machine: Machine, options: WorldOptions) {
    this.#machine = machine
    this.#maxSteps = options.maxSteps ?? 256
    this.#fault = options.fault ?? (() => undefined)
    this.#log = options.log
    this.#sessions = options.sessions
    this.#files = options.files ?? new FileGraph(machine.memory)
    if (!Number.isSafeInteger(this.#maxSteps) || this.#maxSteps <= 0) throw new Error("maxSteps must be a positive integer")
    this.#sessions?.connect((notice) => this.#process(notice))
    this.#sessions?.restore(this.lineage())
    machine.absorb(() => this.#absorb())
    // THE RETURN DOOR: a detached future's return is a machine-side word —
    // staged while a pass runs, absorbed at the cycle boundary, waking an
    // idle machine; then the record decides which futures still live.
    machine.returns((content) => this.notice(content, "processor", true))
    machine.reviveFutures()
    // STAGE-2 REVIVAL KICK: a head that names an open bundle was cut
    // mid-settle by a power loss — the record owns the work, so power-on
    // resumes the settle without waiting for a word.
    if (this.#openBundle()) {
      const revision = ++this.#revision
      this.#setBusy(true, false)
      this.#log?.info("run_queued", { run: revision, revival: true })
      this.#queueRun(revision)
    }
  }

  /** The one reading of "an open bundle stands at the head": a non-halted
   * output is a request whose slots await their results — the state a cut
   * settle leaves behind, and the state a word must never bury. */
  #openBundle(): boolean {
    const block = this.memory.get(this.registers.head)
    return block?.body.kind === "output" && !this.halted
  }

  get identity(): string {
    return this.#machine.machineId
  }

  get memory() {
    return this.#machine.memory
  }

  get modelName(): string {
    return this.#machine.modelName
  }

  get registers() {
    return this.#machine.registers
  }

  get busy(): boolean {
    return this.#busy
  }

  get halted(): boolean {
    return this.#machine.halted
  }

  context() {
    return this.#machine.context()
  }

  read(value: string | Address): Block | undefined {
    return this.memory.get(typeof value === "string" ? Address.parse(value) : value)
  }

  inspect(value: string | Address): WorldMemoryEntry | undefined {
    const address = typeof value === "string" ? Address.parse(value) : value
    const entry = this.memory.inspect(address)
    if (entry === undefined) return undefined
    if (entry instanceof Blob) return { kind: "blob", blob: entry }
    return { kind: "block", block: entry, size: entry.size }
  }

  subscribe(listener: (head: Address) => void): () => void {
    return this.#machine.subscribe(listener)
  }

  subscribeActivity(listener: () => void): () => void {
    this.#activity.add(listener)
    const releaseProjection = this.#machine.subscribeProjection(listener)
    return () => {
      this.#activity.delete(listener)
      releaseProjection()
    }
  }

  projection() {
    return this.#machine.projection()
  }

  input(content: Content, provenance: Provenance = "world"): Address {
    return this.#machine.input(content, provenance)
  }

  /** Commit input immediately, then settle exactly the newest requested run.
   * THE SETTLE IS NOT A COMPLETION: a word arriving while the run stands
   * inside a fork-join settle has no model pass to supersede — it stages
   * at the door and absorbs at the join boundary, and the settling work
   * lives (an operator addendum once killed three mid-flight researchers,
   * and the record showed nothing). Only the explicit interrupt tears a
   * settle; a staged word answers no address yet. */
  send(content: Content, provenance: Provenance = "world"): Address | undefined {
    if (provenance === "world") this.#sessions?.heard()
    if (this.#busy && (this.#machine.settling || this.#openBundle())) {
      this.notice(content, provenance, true)
      return undefined
    }
    const superseded = this.#active !== undefined
    this.#active?.abort()
    const revision = ++this.#revision
    this.#setBusy(true, false)
    let address: Address
    try {
      address = this.input(content, provenance)
      this.#log?.info("run_queued", { run: revision, input: address.value, provenance, superseded })
    } catch (error) {
      if (revision === this.#revision) this.#setBusy(false)
      throw error
    }
    this.#queueRun(revision)
    return address
  }

  /** One spelling of the queued run: the newest revision settles on the
   * tail, and its drain flushes whatever the pass left staged. */
  #queueRun(revision: number): void {
    const prior = this.#tail
    this.#tail = prior.catch(() => undefined).then(async () => {
      if (revision !== this.#revision) return
      const active = new AbortController()
      this.#active = active
      this.#log?.info("run_started", { run: revision, head: this.registers.head.value, ...(this.registers.frame === undefined ? {} : { frame: this.registers.frame.value }) })
      try {
        await this.#machine.run(this.#maxSteps, active.signal, revision)
      } catch (error) {
        if (active.signal.aborted) {
          this.#log?.info("run_interrupted", { run: revision, head: this.registers.head.value })
        } else {
          this.#log?.fault("run_failed", { run: revision, head: this.registers.head.value, hint: error instanceof Error ? error.message : String(error) })
          this.#fault(error)
        }
      } finally {
        if (revision === this.#revision) {
          this.#active = undefined
          this.#setBusy(false)
          this.#log?.info("run_drained", { run: revision, head: this.registers.head.value })
          this.#flush(true)
        }
      }
    })
  }

  async run(maxSteps = this.#maxSteps, signal?: AbortSignal): Promise<Readonly<{ head: string; halted: boolean; steps: number }>> {
    this.#direct += 1
    try {
      const result = await this.#machine.run(maxSteps, signal)
      this.#direct -= 1
      this.#flush(true)
      if (this.#busy) await this.#quiet()
      return { head: this.registers.head.value, halted: this.halted, steps: result.steps }
    } catch (error) {
      this.#direct -= 1
      if (signal?.aborted === true || !(error instanceof DOMException) || error.name !== "AbortError") throw error
      // Superseded: a newer queued run (an operator word) owns the
      // continuation. Supersession is cancellation, not a fault — this door
      // follows the queue to quiet instead of failing the task.
      this.#log?.info("run_superseded", { head: this.registers.head.value })
      await this.#quiet()
      return { head: this.registers.head.value, halted: this.halted, steps: 0 }
    }
  }

  async #quiet(): Promise<void> {
    for (;;) {
      await this.#tail.catch(() => undefined)
      if (!this.#busy) break
    }
  }

  async interrupt(): Promise<boolean> {
    const run = this.#revision
    this.#log?.info("interrupt_requested", { run, busy: this.#busy, active: this.#active !== undefined, head: this.registers.head.value, ...(this.registers.frame === undefined ? {} : { frame: this.registers.frame.value }) })
    if (!this.#busy) {
      this.#log?.info("interrupt_ignored", { run, reason: "idle", head: this.registers.head.value })
      return false
    }
    const active = this.#active
    this.#revision += 1
    this.#active = undefined
    this.#setBusy(false)
    active?.abort()
    this.#log?.info("interrupt_signalled", { run, active: active !== undefined, head: this.registers.head.value })
    await this.#tail.catch(() => undefined)
    // THE EVICTION SPEAKS: a settle torn by this interrupt answers every
    // abandoned slot with a receipt BEFORE any staged word lands — the
    // record never shows an open bundle nobody serves.
    if (this.#machine.abandonBundle()) this.#log?.info("interrupt_receipted", { run, head: this.registers.head.value })
    this.#flush(false)
    this.#log?.info("interrupt_drained", { run, head: this.registers.head.value, busy: this.#busy })
    return true
  }

  async shutdown(): Promise<void> {
    await this.interrupt()
    await this.#sessions?.shutdown()
    this.#machine.stop()
  }

  /** The cycle is the interrupt atom: a machine-side word (a process event, a
   * monitor alarm) observed while a pass is active is staged at the door and
   * absorbed at the running pass's next cycle boundary; whatever the final
   * cycle leaves staged is committed at the pass's yield. Only an operator
   * word supersedes a pass in flight. */
  notice(content: Content, provenance: Provenance = "process", wake = true): void {
    if (this.#busy || this.#direct > 0) {
      this.#staged.push({ content, wake, provenance })
      return
    }
    if (wake) this.send(content, provenance)
    else this.input(content, provenance)
  }

  #process(notice: SessionNotice): void {
    this.notice(notice.content, "process", notice.wake)
  }

  /** Instruction-boundary service: the loop drains the staged words into the
   * running pass, so the next cycle compiles them instead of waiting for the
   * pass to yield. */
  #absorb(): void {
    while (this.#staged.length > 0) {
      const notice = this.#staged.shift()
      if (notice === undefined) break
      try {
        this.input(notice.content, notice.provenance)
      } catch (error) {
        this.#log?.fault("absorb_failed", { hint: error instanceof Error ? error.message : String(error) })
        this.#fault(error)
      }
    }
  }

  #flush(mayWake: boolean): void {
    if (this.#staged.length === 0) return
    const staged = this.#staged.splice(0)
    const wake = mayWake && staged.some((notice) => notice.wake)
    try {
      for (const notice of staged.slice(0, wake ? -1 : staged.length)) this.input(notice.content, notice.provenance)
      const last = staged[staged.length - 1]
      if (wake && last !== undefined) this.send(last.content, last.provenance)
    } catch (error) {
      this.#log?.fault("flush_failed", { staged: staged.length, hint: error instanceof Error ? error.message : String(error) })
      this.#fault(error)
    }
  }

  #setBusy(value: boolean, notify = true): void {
    if (this.#busy === value) return
    this.#busy = value
    if (!notify) return
    for (const listener of this.#activity) {
      try {
        listener()
      } catch {
        /* activity observers do not own the run */
      }
    }
  }

  export(root: Address = this.registers.head): Bundle {
    return Bundle.export(this.memory, [root])
  }

  import(bundle: Bundle): readonly Address[] {
    return bundle.import(this.memory)
  }

  lineage(roots: readonly Address[] = [this.registers.head]): readonly Block[] {
    return new Graph(this.memory).closure(roots).entries
      .filter((entry): entry is Block => entry instanceof Block)
      .filter((block) => block.body.kind === "input" || block.body.kind === "output" || block.body.kind === "result")
  }

  payload(descriptor: Address): Payload {
    return Payload.open(this.memory, descriptor)
  }

  /** The live views of running sessions — process authority projected,
   * never memory: the record keeps declaration facts, the registry the
   * addresses, and a dead process's view is already gone. */
  views(): readonly LiveView[] {
    return this.#sessions?.views() ?? []
  }

  /** The pane relay's two lookups — transport asks, the registry owns. */
  paneByToken(token: string): PaneSession | undefined {
    return this.#sessions?.paneByToken(token)
  }

  paneByProcess(process: string): PaneSession | undefined {
    return this.#sessions?.paneByProcess(process)
  }

  upload(pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance = "world"): Promise<Payload> {
    return this.#files.readStream(pieces, mediaType, provenance)
  }
}
