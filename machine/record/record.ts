import { Address } from "./address.ts"
import { Block } from "./block.ts"
import { Commit, type Move } from "./commit.ts"
import type { RecordStore } from "./store.ts"

/** A commit placed on the spine: its position is a derived index, never the truth. */
export type Committed = Readonly<{ commit: Commit; sequence: number }>

/** The expected outcome of optimistic concurrency: the tip or a head moved since it was read. */
export class Conflict {
  readonly reason: string

  constructor(reason: string) {
    this.reason = reason
  }
}

export type CommitInput = Readonly<{
  /** The tip the caller read; the commit takes effect only if it is still the tip. */
  expected: Address | undefined
  /** The heads to move; each `before` must still be the head's value. */
  moves: readonly Move[]
  /** New blocks in order, each after the blocks its edges name. Blocks already stored are skipped. */
  blocks: readonly Block[]
}>

/** The truth of what happened: a graph of immutable blocks with a spine of commits.
 * Heads, positions and the spine order are indexes derived from the record on open. */
export class Record {
  readonly #store: RecordStore
  readonly #heads = new Map<string, Address>()
  readonly #spine: Committed[] = []
  readonly #positions = new Map<string, number>()
  readonly #watchers = new Set<(committed: Committed) => void>()
  readonly #onWatcherError: (error: unknown) => void

  private constructor(store: RecordStore, onWatcherError: (error: unknown) => void) {
    this.#store = store
    this.#onWatcherError = onWatcherError
  }

  /** Derives the heads and the spine by replaying every commit from the first. A watcher that throws is
   * removed and its error handed to `onWatcherError`; by default the error surfaces on its own. */
  static open(store: RecordStore, options: Readonly<{ onWatcherError?: (error: unknown) => void }> = {}): Record {
    const record = new Record(store, options.onWatcherError ?? (error => queueMicrotask(() => { throw error })))
    const chain: Commit[] = []
    for (let at = store.tip(); at !== undefined;) {
      const block = record.get(at)
      if (block === undefined) throw new Error(`the record's spine reaches absent commit ${at}`)
      const commit = Commit.decode(block)
      chain.push(commit)
      at = commit.parent
    }
    for (const commit of chain.reverse()) {
      for (const move of commit.moves) {
        if (!Address.same(record.#heads.get(move.head), move.before)) throw new Error(`commit ${commit.address} moves head ${move.head} from a value it did not hold`)
      }
      record.#place(commit)
    }
    return record
  }

  get tip(): Address | undefined {
    return this.#spine.at(-1)?.commit.address
  }

  /** The number of commits on the spine. */
  get length(): number {
    return this.#spine.length
  }

  get(address: Address): Block | undefined {
    const bytes = this.#store.read(address)
    return bytes === undefined ? undefined : Block.decode(bytes)
  }

  has(address: Address): boolean {
    return this.#store.read(address) !== undefined
  }

  head(name: string): Address | undefined {
    return this.#heads.get(name)
  }

  heads(): ReadonlyMap<string, Address> {
    return new Map(this.#heads)
  }

  /** One transaction: the new blocks, then one commit moving every head at once, or nothing. */
  commit(input: CommitInput): Committed | Conflict {
    if (!Address.same(input.expected, this.tip)) return new Conflict("the tip moved")
    const staged = new Map<string, Block>()
    const stands = (address: Address): boolean => staged.has(address.toString()) || this.has(address)
    for (const block of input.blocks) {
      if (stands(block.address)) continue
      for (const edge of block.edges) if (!stands(edge)) throw new Error(`block ${block.address} names edge ${edge}, which does not stand before it`)
      staged.set(block.address.toString(), block)
    }
    for (const move of input.moves) {
      if (!Address.same(this.#heads.get(move.head), move.before)) return new Conflict(`head ${move.head} moved`)
      if (move.after !== undefined && !stands(move.after)) throw new Error(`head ${move.head} would point to ${move.after}, which does not stand`)
    }
    const commit = new Commit(this.tip, input.moves)
    if (!this.#store.write(input.expected, [...staged.values()], commit.block)) return new Conflict("the tip moved in the store")
    const committed = this.#place(commit)
    for (const watcher of [...this.#watchers]) {
      try {
        watcher(committed)
      } catch (error) {
        // A watcher fails after the commit is durable: the commit stands, and the failure is reported, not lost.
        this.#watchers.delete(watcher)
        this.#onWatcherError(error)
      }
    }
    return committed
  }

  /** The commits after a position on the spine, in order; all of them when no position is given. */
  commits(after?: Address): readonly Committed[] {
    if (after === undefined) return Object.freeze([...this.#spine])
    const position = this.#positions.get(after.toString())
    if (position === undefined) throw new Error(`${after} is not a commit on this record's spine`)
    return Object.freeze(this.#spine.slice(position + 1))
  }

  /** Called after each durable commit. Returns the function that stops watching. */
  watch(watcher: (committed: Committed) => void): () => void {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  /** Maintenance: re-derives every stored block's address and refuses any mismatch. Returns the count. */
  scrub(): number {
    let count = 0
    for (const address of this.#store.addresses()) {
      const block = this.get(address)
      if (block === undefined || !block.address.equals(address)) throw new Error(`stored block ${address} does not stand at its own address`)
      count++
    }
    return count
  }

  #place(commit: Commit): Committed {
    for (const move of commit.moves) {
      if (move.after === undefined) this.#heads.delete(move.head)
      else this.#heads.set(move.head, move.after)
    }
    const committed = Object.freeze({ commit, sequence: this.#spine.length })
    this.#positions.set(commit.address.toString(), committed.sequence)
    this.#spine.push(committed)
    return committed
  }
}
