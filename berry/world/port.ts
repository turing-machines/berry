import { Address } from "../memory/address.ts"
import type { Block, Content, Provenance } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { MemoryGraph } from "../memory/graph.ts"
import { Payload } from "../memory/payload.ts"
import type { Context, Registers } from "../processor/compile.ts"
import type { Machine } from "../machine.ts"

export type WorldOptions = Readonly<{
  maxSteps?: number
  fault?: (error: unknown) => void
}>

export type WorldMemoryEntry =
  | Readonly<{ kind: "block"; block: Block; size: number }>
  | Readonly<{ kind: "leaf"; address: Address; size: number }>

/** The outside world's single door into one started language machine. */
export class World {
  readonly #machine: Machine
  readonly #maxSteps: number
  readonly #fault: (error: unknown) => void
  readonly #activity = new Set<() => void>()
  #active: AbortController | undefined
  #tail: Promise<void> = Promise.resolve()
  #revision = 0
  #busy = false

  constructor(machine: Machine, options: WorldOptions = {}) {
    this.#machine = machine
    this.#maxSteps = options.maxSteps ?? 256
    this.#fault = options.fault ?? (() => undefined)
    if (!Number.isSafeInteger(this.#maxSteps) || this.#maxSteps <= 0) throw new Error("maxSteps must be a positive integer")
  }

  get memory() {
    return this.#machine.memory
  }

  get modelName(): string {
    return this.#machine.modelName
  }

  get registers(): Registers {
    return this.#machine.registers
  }

  get busy(): boolean {
    return this.#busy
  }

  get halted(): boolean {
    return this.#machine.halted
  }

  context(): Context {
    return this.#machine.context()
  }

  read(value: string | Address): Block | undefined {
    return this.memory.read(typeof value === "string" ? Address.parse(value) : value)
  }

  inspect(value: string | Address): WorldMemoryEntry | undefined {
    const address = typeof value === "string" ? Address.parse(value) : value
    const entry = this.memory.entry(address)
    if (entry === undefined) return undefined
    if (entry.domain === "leaf") return { kind: "leaf", address, size: entry.bytes.length }
    const block = this.memory.read(address)
    return block === undefined ? undefined : { kind: "block", block, size: entry.bytes.length }
  }

  subscribe(listener: (head: Address) => void): () => void {
    return this.#machine.subscribe(listener)
  }

  subscribeActivity(listener: () => void): () => void {
    this.#activity.add(listener)
    return () => this.#activity.delete(listener)
  }

  input(content: Content): Address {
    return this.#machine.input(content)
  }

  /** Commit input immediately, then settle exactly the newest requested run. */
  send(content: Content): Address {
    this.#active?.abort()
    const revision = ++this.#revision
    this.#setBusy(true, false)
    let address: Address
    try {
      address = this.input(content)
    } catch (error) {
      if (revision === this.#revision) this.#setBusy(false)
      throw error
    }
    const prior = this.#tail
    this.#tail = prior.catch(() => undefined).then(async () => {
      if (revision !== this.#revision) return
      const active = new AbortController()
      this.#active = active
      try {
        await this.#machine.run(this.#maxSteps, active.signal)
      } catch (error) {
        if (!active.signal.aborted) this.#fault(error)
      } finally {
        if (revision === this.#revision) {
          this.#active = undefined
          this.#setBusy(false)
        }
      }
    })
    return address
  }

  async run(maxSteps = this.#maxSteps, signal?: AbortSignal): Promise<Readonly<{ head: string; halted: boolean; steps: number }>> {
    const result = await this.#machine.run(maxSteps, signal)
    return { ...result, head: result.head.value }
  }

  async interrupt(): Promise<boolean> {
    if (!this.#busy) return false
    const active = this.#active
    this.#revision += 1
    this.#active = undefined
    this.#setBusy(false)
    active?.abort()
    await this.#tail.catch(() => undefined)
    return true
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
    return new MemoryGraph(this.memory).closure([root]).entries
      .filter((entry) => entry.domain === "record")
      .map((entry) => this.memory.read(entry.address))
      .filter((block): block is Block => block !== undefined)
  }

  lineage(): readonly Block[] {
    return this.closure(this.registers.head).filter((block) => block.body.kind === "input" || block.body.kind === "output" || block.body.kind === "result")
  }

  payload(descriptor: Address): Payload {
    return Payload.open(this.memory, descriptor)
  }

  upload(pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance = "world"): Promise<Payload> {
    return Payload.write(this.memory, pieces, mediaType, provenance)
  }
}
