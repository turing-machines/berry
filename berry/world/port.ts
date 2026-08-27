import { Address } from "../memory/address.ts"
import { Blob } from "../memory/blob.ts"
import { Block, type Content, type Provenance } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { Graph } from "../memory/graph.ts"
import { Payload } from "../memory/payload.ts"
import type { Machine } from "../machine.ts"
import type { LogPort } from "../processor/port.ts"
import type { ComputerSessions, SessionNotice } from "./process.ts"
import { FileGraph } from "./files.ts"

export type WorldOptions = Readonly<{
  maxSteps?: number
  fault?: (error: unknown) => void
  sessions?: ComputerSessions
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
  #active: AbortController | undefined
  #tail: Promise<void> = Promise.resolve()
  #revision = 0
  #busy = false
  readonly #sessions: ComputerSessions | undefined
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

  /** Commit input immediately, then settle exactly the newest requested run. */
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
        }
      }
    })
    return address
  }

  async run(maxSteps = this.#maxSteps, signal?: AbortSignal): Promise<Readonly<{ head: string; halted: boolean; steps: number }>> {
    try {
      const result = await this.#machine.run(maxSteps, signal)
      return { ...result, head: result.head.value }
    } catch (error) {
      if (signal?.aborted === true || !(error instanceof DOMException) || error.name !== "AbortError") throw error
      // Superseded: a newer queued run (a process event, an operator word)
      // owns the continuation. Supersession is cancellation, not a fault —
      // this door follows the queue to quiet instead of failing the task.
      this.#log?.info("run_superseded", { head: this.registers.head.value })
      for (;;) {
        await this.#tail.catch(() => undefined)
        if (!this.#busy) break
      }
      return { head: this.registers.head.value, halted: this.halted, steps: 0 }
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
    this.#log?.info("interrupt_drained", { run, head: this.registers.head.value, busy: this.#busy })
    return true
  }

  async shutdown(): Promise<void> {
    await this.interrupt()
    await this.#sessions?.shutdown()
    this.#machine.stop()
  }

  #process(notice: SessionNotice): void {
    if (notice.wake) this.send(notice.content, "process")
    else this.input(notice.content, "process")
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

  bundle(root: Address = this.registers.head): Bundle {
    return Bundle.capture(this.memory, [root])
  }

  install(bundle: Bundle): readonly Address[] {
    return bundle.install(this.memory)
  }

  closure(root: Address): readonly Block[] {
    return new Graph(this.memory).closure([root]).entries
      .filter((entry): entry is Block => entry instanceof Block)
  }

  lineage(roots: readonly Address[] = [this.registers.head]): readonly Block[] {
    return new Graph(this.memory).closure(roots).entries
      .filter((entry): entry is Block => entry instanceof Block)
      .filter((block) => block.body.kind === "input" || block.body.kind === "output" || block.body.kind === "result")
  }

  payload(descriptor: Address): Payload {
    return Payload.open(this.memory, descriptor)
  }

  upload(pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance = "world"): Promise<Payload> {
    return this.#files.captureStream(pieces, mediaType, provenance)
  }
}
