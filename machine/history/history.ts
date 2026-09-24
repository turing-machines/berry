import { Address } from "./address.ts"
import { Block } from "./block.ts"
import { canonicalBytes, isJsonObject, parseCanonical, type Json } from "./canonical.ts"
import { Commit, type Move } from "./commit.ts"
import type { HistoryStore } from "./store.ts"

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

/** Heads the history keeps for itself; callers never move them. */
const RESERVED = "history:"
/** The head that points at the latest index snapshot. */
const INDEX_HEAD = `${RESERVED}index`

type Snapshot = Readonly<{ covers: Address | undefined; sequence: number; heads: ReadonlyMap<string, Address> }>

/** An index snapshot: the heads as they stood at the commit it covers, and that commit's position.
 * It never holds the index head itself, so older snapshots stay collectable once the spine before them is cut. */
const snapshotBlock = (snapshot: Snapshot): Block => {
  const heads = [...snapshot.heads].filter(([name]) => name !== INDEX_HEAD)
  const data: Json = { index: { covers: snapshot.covers?.toString() ?? null, sequence: snapshot.sequence, heads: Object.fromEntries(heads.map(([name, value]) => [name, value.toString()])) } }
  return new Block(canonicalBytes(data), [...(snapshot.covers === undefined ? [] : [snapshot.covers]), ...heads.map(([, value]) => value)])
}

const readSnapshot = (block: Block): Snapshot => {
  const value = parseCanonical(block.data())
  const body = isJsonObject(value) ? value["index"] : undefined
  if (!isJsonObject(body) || !isJsonObject(body["heads"]) || typeof body["sequence"] !== "number") throw new Error(`block ${block.address} is not an index snapshot`)
  const covers = body["covers"]
  const snapshot: Snapshot = {
    covers: covers === null ? undefined : Address.parse(String(covers)),
    sequence: body["sequence"],
    heads: new Map(Object.entries(body["heads"]).map(([name, held]) => [name, Address.parse(String(held))])),
  }
  if (!snapshotBlock(snapshot).equals(block)) throw new Error(`block ${block.address} is not an index snapshot's canonical encoding`)
  return snapshot
}

/** The truth of what happened: a graph of immutable blocks with a spine of commits. Heads, positions and the
 * spine order are indexes derived on open, from the latest index snapshot and the commits after it. */
export class History {
  readonly #store: HistoryStore
  readonly #heads = new Map<string, Address>()
  /** The commits loaded so far, in order: the tail after the latest snapshot, extended backward on demand. */
  #loaded: Committed[] = []
  readonly #positions = new Map<string, number>()
  readonly #watchers = new Set<(committed: Committed) => void>()
  readonly #onWatcherError: (error: unknown) => void

  private constructor(store: HistoryStore, onWatcherError: (error: unknown) => void) {
    this.#store = store
    this.#onWatcherError = onWatcherError
  }

  /** Loads the latest index snapshot and replays the commits after it; with no snapshot, replays from the first.
   * A watcher that throws is removed and its error handed to `onWatcherError`; by default it surfaces on its own. */
  static open(store: HistoryStore, options: Readonly<{ onWatcherError?: (error: unknown) => void }> = {}): History {
    const history = new History(store, options.onWatcherError ?? (error => queueMicrotask(() => { throw error })))
    const tail: Commit[] = []
    let snapshot: Snapshot | undefined
    for (let at = store.tip(); at !== undefined;) {
      const commit = history.#commitAt(at)
      tail.push(commit)
      const indexed = commit.moves.find(move => move.head === INDEX_HEAD && move.after !== undefined)
      if (indexed !== undefined) {
        snapshot = readSnapshot(history.#blockAt(indexed.after!))
        if (!Address.same(snapshot.covers, commit.parent)) throw new Error(`index snapshot ${indexed.after} does not cover the commit before ${commit.address}`)
        // The snapshot leaves out the index head; the commit that placed it says what it replaced.
        for (const [name, value] of snapshot.heads) history.#heads.set(name, value)
        if (indexed.before !== undefined) history.#heads.set(INDEX_HEAD, indexed.before)
        break
      }
      at = commit.parent
    }
    let sequence = snapshot === undefined ? 0 : snapshot.sequence + 1
    for (const commit of tail.reverse()) {
      for (const move of commit.moves) {
        if (!Address.same(history.#heads.get(move.head), move.before)) throw new Error(`commit ${commit.address} moves head ${move.head} from a value it did not hold`)
      }
      history.#place(commit, sequence++)
    }
    return history
  }

  get tip(): Address | undefined {
    return this.#loaded.at(-1)?.commit.address
  }

  /** The number of commits on the spine. */
  get length(): number {
    const last = this.#loaded.at(-1)
    return last === undefined ? 0 : last.sequence + 1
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
    const reserved = input.moves.find(move => move.head.startsWith(RESERVED))
    if (reserved !== undefined) throw new Error(`head ${reserved.head} is the history's own`)
    return this.#commit(input)
  }

  /** Writes an index snapshot of the heads at the tip, placed by a commit on the index head. When to take one
   * is the caller's policy; opening then replays only the commits after the latest snapshot. */
  snapshot(): Committed | Conflict {
    const block = snapshotBlock({ covers: this.tip, sequence: this.length - 1, heads: this.#heads })
    return this.#commit({ expected: this.tip, moves: [{ head: INDEX_HEAD, before: this.#heads.get(INDEX_HEAD), after: block.address }], blocks: [block] })
  }

  /** The commits after a position on the spine, in order; all of them when no position is given.
   * Commits before the latest snapshot are read back along the spine only when asked for. */
  commits(after?: Address): readonly Committed[] {
    if (after === undefined) {
      this.#loadBack(() => false)
      return Object.freeze([...this.#loaded])
    }
    const key = after.toString()
    if (!this.#positions.has(key)) this.#loadBack(commit => commit.address.equals(after))
    const position = this.#positions.get(key)
    if (position === undefined) throw new Error(`${after} is not a commit on this history's spine`)
    return Object.freeze(this.#loaded.filter(entry => entry.sequence > position))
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

  #commit(input: CommitInput): Committed | Conflict {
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
    const committed = this.#place(commit, this.length)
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

  #place(commit: Commit, sequence: number): Committed {
    for (const move of commit.moves) {
      if (move.after === undefined) this.#heads.delete(move.head)
      else this.#heads.set(move.head, move.after)
    }
    const committed = Object.freeze({ commit, sequence })
    this.#positions.set(commit.address.toString(), sequence)
    this.#loaded.push(committed)
    return committed
  }

  /** Reads commits before the first loaded one along the spine, until `found` holds or the first commit. */
  #loadBack(found: (commit: Commit) => boolean): void {
    const earlier: Commit[] = []
    let sequence = this.#loaded[0]?.sequence ?? 0
    for (let at = this.#loaded[0]?.commit.parent; at !== undefined && sequence > 0;) {
      const commit = this.#commitAt(at)
      earlier.push(commit)
      sequence--
      if (found(commit)) break
      at = commit.parent
    }
    const placed = earlier.map((commit, at) => Object.freeze({ commit, sequence: (this.#loaded[0]?.sequence ?? 0) - 1 - at }))
    for (const entry of placed) this.#positions.set(entry.commit.address.toString(), entry.sequence)
    this.#loaded = [...placed.reverse(), ...this.#loaded]
  }

  #blockAt(address: Address): Block {
    const block = this.get(address)
    if (block === undefined) throw new Error(`the history's spine reaches absent block ${address}`)
    return block
  }

  #commitAt(address: Address): Commit {
    return Commit.decode(this.#blockAt(address))
  }
}
