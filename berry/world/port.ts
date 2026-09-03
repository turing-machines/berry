import { Address } from "../memory/address.ts"
import { Blob } from "../memory/blob.ts"
import { Block, isTrace, type Content, type Output, type Provenance } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { Graph } from "../memory/graph.ts"
import { Payload } from "../memory/payload.ts"
import type { Machine, ModelAssembly } from "../machine.ts"
import type { LogPort, Price, Resources, Spent, Wall } from "../processor/port.ts"
import type { SessionNotice } from "./process.ts"
import type { LiveRoute, LiveView } from "./registry.ts"
import type { PaneSession } from "./pane.ts"
import { FileGraph } from "./files.ts"
import { ProgressMonitor, StepMonitor, TokenMonitor } from "./monitor.ts"

/** The face of the process-session subsystem that the door depends on. */
export type SessionsPort = Readonly<{
  connect(deliver: (notice: SessionNotice) => void): void
  restore(blocks: readonly Block[]): void
  heard(): void
  shutdown(): Promise<void>
  /** No live external effect can still speak into the current epoch. */
  quiet(): boolean
  /** derived presentation of the standing route and pane leases */
  views(): readonly LiveView[]
  /** resolve one process-owned route inside the server; never a public wire */
  route(process: string): LiveRoute | undefined
  /** the pane relay: the drive side opens by minted token, the host
   * side by process behind the door's origin gate */
  paneByToken(token: string): PaneSession | undefined
  paneByProcess(process: string): PaneSession | undefined
}>

type Staged =
  | Readonly<{ kind: "word"; content: Content; wake: boolean; provenance: Provenance }>
  | Readonly<{ kind: "select"; assembly: ModelAssembly }>
  | Readonly<{ kind: "reseed"; bundle: Bundle }>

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
  /** THE STAGE: what arrived while a pass ran — words, and the operator's
   * model selection — absorbed in order at the next cycle boundary. */
  readonly #staged: Staged[] = []
  #active: AbortController | undefined
  #tail: Promise<void> = Promise.resolve()
  #revision = 0
  #busy = false
  #direct = 0
  readonly #sessions: SessionsPort | undefined
  readonly #files: FileGraph
  /** the contract's token sum at the last observation — marks already
   * spoken stand in the record and are not spoken twice */
  #tokensSeen: number | undefined
  /** THE OUTSIDE WALL standing: the deadline exhausted — asked by the loop
   * before every cycle until a redeclaration lifts it */
  #outsideWall: Wall | undefined

  constructor(machine: Machine, options: WorldOptions) {
    this.#machine = machine
    this.#maxSteps = options.maxSteps ?? 256
    this.#fault = options.fault ?? (() => undefined)
    this.#log = options.log
    this.#sessions = options.sessions
    this.#files = options.files ?? new FileGraph(machine.memory)
    if (!Number.isSafeInteger(this.#maxSteps) || this.#maxSteps <= 0) throw new Error("maxSteps must be a positive integer")
    this.#sessions?.connect((notice) => this.notice(notice.content, "process", notice.wake))
    this.#sessions?.restore(this.lineage())
    machine.absorb(() => this.#absorb())
    // THE WAKE DOOR: a continuation-worthy result on an idle machine begins
    // the next pass — the last ordinary-tool landing, or every frame return.
    machine.wake(() => this.#woken())
    // THE WORLD'S WALLS stand at the cycle boundary: the deadline once it
    // has passed, the progress guard always — the loop asks before every
    // cycle, the policy stays here, the watchdog transition stays the loop's
    machine.guard(() => this.#outsideWall ?? this.#progressWall())
    // the marks already spoken stand in the record: the door starts
    // counting from the standing spend, not from zero
    try {
      this.#tokensSeen = machine.spent().tokens.total
    } catch {
      /* an invalid register file has no fold; the first commit sets it */
    }
    // REVIVAL KICK: the record's open work — a request cut before its
    // slots answered — resumes at power-on without waiting for a word.
    if (machine.openWork()) this.#kick()
  }

  #woken(): void {
    // an active run drives its own continuation; the kick serves only the
    // idle machine whose join completed with nobody waiting
    if (this.#direct === 0 && !this.#busy) this.#kick()
  }

  #kick(): void {
    const revision = ++this.#revision
    this.#setBusy(true, false)
    this.#log?.info("run_queued", { run: revision, wake: true })
    this.#queueRun(revision)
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

  get epoch(): string {
    return this.#machine.epoch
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

  /** The declared resource table (§12) the machine runs under. */
  get resources(): Resources {
    return this.#machine.resources
  }

  get outputWindow(): number {
    return this.#machine.outputWindow
  }

  get price(): Price | undefined {
    return this.#machine.price
  }

  /** THE SPEND of the standing contract, top line and live children. */
  spent(): Spent {
    return this.#machine.spent()
  }

  /** One line's spend from its own start — a frame's cost. */
  spentAt(head: Address): Spent {
    return this.#machine.spentAt(head)
  }

  /** THE OUTSIDE WALL — the deadline exhausted: the pass in flight is
   * torn, the wall stands at the door, and a pass begins at once so the
   * loop lands the watchdog fact at its first boundary. A halted line
   * takes no second terminal; a redeclaration lifts the wall. */
  async wall(wall: Wall): Promise<void> {
    this.#outsideWall = wall
    this.#log?.warn("wall_reached", { exhausted: wall.exhausted, spent: wall.spent, budget: wall.budget, head: this.registers.head.value })
    await this.interrupt()
    if (!this.halted) this.#kick()
  }

  /** Owner-authorized epoch rotation. The outside door proves that no queued
   * word, run, direct drive, or Computer session can cross the boundary; the
   * Machine then proves the graph-side quiescence and value-only closure. */
  rotate(namespace: Address): Address {
    if (this.#busy || this.#direct > 0 || this.#staged.length > 0) throw new Error("epoch rotation requires a quiet World door")
    if (this.#sessions?.quiet() === false) throw new Error("epoch rotation requires no live Computer sessions")
    return this.#machine.rotate(namespace).head
  }

  /** THE MODEL SELECTION DOOR: the operator moves the machine onto another
   * assembly, at any moment. While a pass runs the selection is staged like
   * a word and lands at the next cycle boundary — the pass in flight
   * finishes under its organ, the next cycle runs under the new one; on an
   * idle machine the boundary is now. */
  select(assembly: ModelAssembly): void {
    if (this.#busy || this.#direct > 0) {
      this.#staged.push({ kind: "select", assembly })
      this.#log?.info("model_staged", { model: assembly.modelName, head: this.registers.head.value })
      return
    }
    this.#select(assembly)
  }

  #select(assembly: ModelAssembly): void {
    const head = this.#machine.select(assembly).head
    // the operator's declaration is the contract raised: an outside wall
    // that stood is lifted, the next pass runs under the new numbers
    this.#outsideWall = undefined
    this.#log?.info("model_selected", { model: assembly.modelName, head: head.value })
  }

  /** THE RESEED DOOR: the operator's namespace act — the seed grew or
   * shrank — lands where a selection lands: at once on an idle machine, at
   * the next cycle boundary while a pass runs. */
  reseed(bundle: Bundle): void {
    if (this.#busy || this.#direct > 0) {
      this.#staged.push({ kind: "reseed", bundle })
      this.#log?.info("reseed_staged", { head: this.registers.head.value })
      return
    }
    this.#reseed(bundle)
  }

  #reseed(bundle: Bundle): void {
    const head = this.#machine.reseed(bundle).head
    this.#log?.info("reseeded", { head: head.value })
  }

  context() {
    return this.#machine.context()
  }

  read(address: Address): Block | undefined {
    return this.memory.get(address)
  }

  inspect(address: Address): WorldMemoryEntry | undefined {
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

  /** Commit input immediately, then settle exactly the newest requested
   * run. Under the uniform form nothing blocks: a superseded run is one
   * model pass at most — concurrent slots live on the lifetime and their
   * landings continue regardless. */
  send(content: Content, provenance: Provenance = "world"): Address {
    if (provenance === "world") this.#sessions?.heard()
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
        await this.#machine.run(this.#budget(), active.signal, revision, (spent, budget, halted) => this.#stepBudget(spent, budget, halted))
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

  /** The run budget: the declared steps, or the door's own default. */
  #budget(): number {
    const declared = this.#machine.resources.steps
    return declared !== undefined && declared > 0 ? declared : this.#maxSteps
  }

  async run(maxSteps = this.#budget(), signal?: AbortSignal): Promise<Readonly<{ head: string; halted: boolean; steps: number }>> {
    this.#direct += 1
    try {
      const result = await this.#machine.run(maxSteps, signal, undefined, (spent, budget, halted) => this.#stepBudget(spent, budget, halted))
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
    // an interrupt tears one model pass; concurrent slots live on the
    // lifetime and their landings continue — nothing is evicted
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
   * monitor event) observed while a pass is active is staged at the door and
   * absorbed at the running pass's next cycle boundary; whatever the final
   * cycle leaves staged is committed at the pass's yield. Only an operator
   * word supersedes a pass in flight. */
  notice(content: Content, provenance: Provenance = "process", wake = true): void {
    if (this.#busy || this.#direct > 0) {
      this.#staged.push({ kind: "word", content, wake, provenance })
      return
    }
    if (wake) this.send(content, provenance)
    else this.input(content, provenance)
  }

  /** Budget accounting is ephemeral execution policy. Unlike an asynchronous
   * clock, this callback already runs exactly after cycle commit, so its
   * observations append now: staging them could let a new operator word
   * overtake the old run's boundary. Steps count the pass; tokens are the
   * contract's fold; the progress guard reads the trailing outputs. */
  #stepBudget(spent: number, budget: number, halted: boolean): void {
    // budget marks are owed only while another cycle can use them; the
    // progress word is owed most of all when the cycle halted — a halting
    // answer repeated on every wake is the loop it names
    if (!halted) {
      for (const content of StepMonitor.at(budget, spent)) this.input(content, "monitor")
      this.#tokenMarks()
    }
    const word = ProgressMonitor.at(this.#repeats())
    if (word !== undefined) this.input(word, "monitor")
  }

  #tokenMarks(): void {
    const budget = this.#machine.resources.tokens
    if (budget === undefined) return
    const total = this.#machine.spent().tokens.total
    const before = this.#tokensSeen ?? total
    this.#tokensSeen = total
    for (const content of TokenMonitor.crossed(budget, this.#machine.outputWindow, Math.min(before, total), total)) this.input(content, "monitor")
  }

  /** The trailing run of identical model outputs on the selected line. */
  #repeats(): number {
    const outputs: Output[] = []
    let cursor: Address | undefined = this.registers.head
    while (cursor !== undefined && outputs.length < ProgressMonitor.WALL) {
      const block = this.memory.get(cursor)
      if (block === undefined || block.body.kind === "data") break
      if (block.body.kind === "output") {
        if (block.provenance !== "model") break
        outputs.push(block.body)
      }
      cursor = block.parents[0]
    }
    return ProgressMonitor.repeats(outputs)
  }

  #progressWall(): Wall | undefined {
    const repeats = this.#repeats()
    return repeats >= ProgressMonitor.WALL ? { exhausted: "progress", spent: repeats, budget: ProgressMonitor.WALL } : undefined
  }

  /** Instruction-boundary service: the loop drains the staged words into the
   * running pass, so the next cycle compiles them instead of waiting for the
   * pass to yield. */
  #absorb(): void {
    while (this.#staged.length > 0) {
      const notice = this.#staged.shift()
      if (notice === undefined) break
      try {
        if (notice.kind === "select") this.#select(notice.assembly)
        else if (notice.kind === "reseed") this.#reseed(notice.bundle)
        else this.input(notice.content, notice.provenance)
      } catch (error) {
        this.#log?.fault("absorb_failed", { hint: error instanceof Error ? error.message : String(error) })
        this.#fault(error)
      }
    }
  }

  #flush(mayWake: boolean): void {
    if (this.#staged.length === 0) return
    const staged = this.#staged.splice(0)
    const words = staged.flatMap((notice) => (notice.kind === "word" ? [notice] : []))
    const last = mayWake && words.some((word) => word.wake) ? words[words.length - 1] : undefined
    try {
      for (const notice of staged) {
        if (notice.kind === "select") this.#select(notice.assembly)
        else if (notice.kind === "reseed") this.#reseed(notice.bundle)
        else if (notice !== last) this.input(notice.content, notice.provenance)
      }
      if (last !== undefined) this.send(last.content, last.provenance)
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
      .filter((block) => isTrace(block.body))
  }

  payload(descriptor: Address): Payload {
    return Payload.open(this.memory, descriptor)
  }

  /** The live views of running sessions — process authority projected,
   * never memory: the record keeps declaration facts, each lease owns its
   * private capability, and a dead process's view is already gone. */
  views(): readonly LiveView[] {
    return this.#sessions?.views() ?? []
  }

  route(process: string): LiveRoute | undefined {
    return this.#sessions?.route(process)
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
