import type { Block, BlockBody, BlockType, Hash } from './block.ts'
import type { Address, BlockStore, RefStore, TapeReader } from './ports.ts'

/**
 * The tape: append-only, content-addressed, never loses anything. A Merkle
 * DAG: blocks may have several parents, and the first parent is always the
 * continuation of the block's own branch (§3 of the concept).
 *
 * Rust: struct Tape { blocks, by_hash, refs } + impl TapeReader.
 */
export class Tape implements TapeReader {
  readonly blocks: Block[] = []
  /**
   * The ref table — the machine's only mutable state: durable names (from
   * 'ref' blocks) and the heads of named branches. Persisted through the
   * RefStore, like .git/refs; the sidecar overlays the replayed blocks.
   */
  readonly refs = new Map<string, Hash>()
  /** Refs are observable: the outside world watches the tape grow. */
  onAppend?: (block: Block) => void

  private readonly store: BlockStore
  private readonly address: Address
  private readonly refStore: RefStore | undefined
  private readonly byHash = new Map<Hash, Block>()

  constructor(store: BlockStore, address: Address, refStore?: RefStore) {
    this.store = store
    this.address = address
    this.refStore = refStore
    for (const b of store.load()) {
      // The tape is content-addressed or it is nothing: every block must
      // still hash to its content, or the Merkle claims are decoration.
      const body: BlockBody = { type: b.type, payload: b.payload, by: b.by, parents: b.parents }
      if (address(body) !== b.hash)
        throw new Error(`tape corrupt: block ${b.hash} does not hash to its content`)
      this.index({ hash: b.hash, ...body })
    }
    for (const [name, at] of Object.entries(refStore?.load() ?? {})) {
      if (this.byHash.has(at)) this.refs.set(name, at)
    }
  }

  /** Move a ref. The only mutation the machine has; persisted immediately. */
  setRef(name: string, at: Hash): void {
    this.refs.set(name, at)
    this.refStore?.save(Object.fromEntries(this.refs))
  }

  private persistRefs(): void {
    this.refStore?.save(Object.fromEntries(this.refs))
  }

  /**
   * Append a block. Parents are explicit and ordered: parents[0] must be the
   * tip of the branch this block continues — use a Branch, which enforces it.
   */
  append(type: BlockType, payload: any, by: string, parents: Hash[]): Block {
    const body = { type, payload, by, parents } // field order is part of the address
    const block: Block = { hash: this.address(body), ...body }
    this.index(block)
    if (type === 'ref') this.persistRefs()
    this.store.save(block)
    this.onAppend?.(block)
    return block
  }

  get(hash: Hash): Block | undefined {
    return this.byHash.get(hash)
  }

  /** Walk the first-parent chain from a block, newest first. */
  *chain(from?: Hash): Generator<Block> {
    let cur = from ? this.byHash.get(from) : undefined
    while (cur) {
      yield cur
      cur = cur.parents[0] ? this.byHash.get(cur.parents[0]) : undefined
    }
  }

  private index(b: Block): void {
    const prior = this.byHash.get(b.hash)
    if (prior) {
      if (JSON.stringify(prior) === JSON.stringify(b)) return // idempotent replay
      throw new Error(`hash collision at ${b.hash} — the address must widen before this tape can grow`)
    }
    this.blocks.push(b)
    this.byHash.set(b.hash, b)
    // During load this only fills the map; the sidecar overlays it after.
    if (b.type === 'ref' && b.payload?.name != null && b.payload?.at != null)
      this.refs.set(String(b.payload.name), String(b.payload.at))
  }
}

/**
 * A branch: a mutable tip over the immutable tape — the Ref of the concept.
 * The only mutable thing in the machine. Appending through a Branch is what
 * guarantees the first-parent rule. A named branch persists its head in the
 * ref table on every advance, so a restart resumes exactly there; unnamed
 * branches (tool calls) are ephemeral — a crash strands their blocks as
 * harmless orphans while the named line stays intact.
 *
 * Rust: struct Branch<'t> { tape: &'t mut Tape, tip: Option<Hash>, name: Option<String> }.
 */
export class Branch {
  readonly tape: Tape
  readonly name: string | undefined
  private _tip: Hash | undefined

  constructor(tape: Tape, tip?: Hash, name?: string) {
    this.tape = tape
    this._tip = tip
    this.name = name
    if (name && tip) tape.setRef(name, tip)
  }

  get tip(): Hash | undefined {
    return this._tip
  }

  /** Extend this branch: the new block's first parent is the branch's tip. */
  append(type: BlockType, payload: any, by: string): Block {
    const b = this.tape.append(type, payload, by, this._tip ? [this._tip] : [])
    this.advance(b.hash)
    return b
  }

  /**
   * Merge another line into this one: first parent is our tip (the branch
   * continues), the second is the merged line's tip (content attached).
   */
  merge(type: BlockType, payload: any, by: string, from: Hash): Block {
    const b = this.tape.append(type, payload, by, this._tip ? [this._tip, from] : [from])
    this.advance(b.hash)
    return b
  }

  /** A new, unnamed branch forked at a block. Free, like git. */
  fork(at: Hash): Branch {
    return new Branch(this.tape, at)
  }

  private advance(to: Hash): void {
    this._tip = to
    if (this.name) this.tape.setRef(this.name, to)
  }
}
