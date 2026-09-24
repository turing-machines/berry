import { Address } from "../record/address.ts"
import type { Block } from "../record/block.ts"
import { Conflict, type Committed, type Record } from "../record/record.ts"
import { sessionHead } from "./sessions.ts"

/** Control's one write path. Births, turns, results and deliveries gather here and land as one atomic commit
 * over every session line they touch, or not at all. */
export class Transaction {
  readonly #record: Record
  readonly #blocks = new Map<string, Block>()
  readonly #heads = new Map<string, Address>()
  /** Calls this change settles and sessions it closes, so one change never settles or closes anything twice. */
  readonly settled = new Set<string>()
  readonly closed = new Set<string>()
  readonly #acts: Array<() => void> = []

  constructor(record: Record) {
    this.#record = record
  }

  stands(address: Address): boolean {
    return this.#blocks.has(address.toString()) || this.#record.has(address)
  }

  /** A block staged by this change or already in the record. */
  get(address: Address): Block | undefined {
    return this.#blocks.get(address.toString()) ?? this.#record.get(address)
  }

  /** Stages blocks in order; returns why they cannot stand, and stages nothing then. */
  add(blocks: readonly Block[]): string | undefined {
    const staged = new Set<string>()
    for (const block of blocks) {
      const missing = block.edges.find(edge => !staged.has(edge.toString()) && !this.stands(edge))
      if (missing !== undefined) return `block ${block.address} names ${missing}, which does not stand before it`
      staged.add(block.address.toString())
    }
    for (const block of blocks) this.#blocks.set(block.address.toString(), block)
    return undefined
  }

  /** The head of a session's line as this change leaves it so far. */
  head(session: Address): Address | undefined {
    return this.#heads.get(session.toString()) ?? this.#record.head(sessionHead(session))
  }

  /** A session is born: its origin is the first event of its line, and its address is the session's id. */
  born(origin: Block): Address {
    if (this.head(origin.address) !== undefined) throw new Error(`session ${origin.address} already stands`)
    this.#blocks.set(origin.address.toString(), origin)
    this.#heads.set(origin.address.toString(), origin.address)
    return origin.address
  }

  /** Appends one event to a session's line, built on the line's current head. */
  append(session: Address, build: (previous: Address) => Block): Block {
    const previous = this.head(session)
    if (previous === undefined) throw new Error(`session ${session} does not stand`)
    const block = build(previous)
    this.#blocks.set(block.address.toString(), block)
    this.#heads.set(session.toString(), block.address)
    return block
  }

  /** Queues an action that runs only once this change is durable: commit first, then act. */
  act(action: () => void): void {
    this.#acts.push(action)
  }

  /** The sessions whose lines this change moves. */
  sessions(): Address[] {
    return [...this.#heads.keys()].map(key => Address.parse(key))
  }

  commit(): Committed | undefined {
    if (this.#heads.size === 0) {
      for (const action of this.#acts.splice(0)) action()
      return undefined
    }
    const moves = [...this.#heads].map(([key, after]) => {
      const head = sessionHead(Address.parse(key))
      return { head, before: this.#record.head(head), after }
    })
    const outcome = this.#record.commit({ expected: this.#record.tip, moves, blocks: [...this.#blocks.values()] })
    // Control is the record's one writer: anything else moving it is a fault, not a retry.
    if (outcome instanceof Conflict) throw new Error(`the record moved under control: ${outcome.reason}`)
    for (const action of this.#acts.splice(0)) action()
    return outcome
  }
}
