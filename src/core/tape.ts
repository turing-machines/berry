import type { Block, BlockBody, BlockType, Hash } from './block.ts'
import { fromBase64, utf8Decode } from './bytes.ts'
import type { Address, BlobStore, BlockStore, RefStore, TapeReader } from './ports.ts'

/**
 * The writer's I-JSON guard (docs/block.md §4): what the address hashes, the
 * store writes, and every language reproduces must be one value. A class
 * instance (Date, Buffer — anything with toJSON) would hash one way and
 * store another; a lone surrogate has no Unicode encoding; NaN/Infinity have
 * no JSON form. Refusing them at append keeps the failure at its cause —
 * not at the next load, where it would poison the whole tape.
 */
function assertJson(v: unknown, path: string): void {
  if (v === null || typeof v === 'boolean') return
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`${path} is ${v} — not a JSON number`)
    return
  }
  if (typeof v === 'string') {
    if (!v.isWellFormed()) throw new Error(`${path} holds a lone surrogate — not expressible as Unicode`)
    return
  }
  if (Array.isArray(v)) {
    v.forEach((x, i) => assertJson(x, `${path}[${i}]`))
    return
  }
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v)
    if (proto !== Object.prototype && proto !== null)
      throw new Error(`${path} is a ${(v as object).constructor?.name ?? 'class'} instance — not plain JSON`)
    for (const [k, x] of Object.entries(v)) {
      if (!k.isWellFormed()) throw new Error(`${path} has a key with a lone surrogate`)
      if (x !== undefined) assertJson(x, `${path}.${k}`) // undefined: dropped by JSON, consistently
    }
    return
  }
  throw new Error(`${path} is a ${typeof v} — not a JSON value`)
}

const HEX64 = /^[0-9a-f]{64}$/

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
  /**
   * Bytes beside the blocks: data blocks reference into it by hash. Part of
   * the tape's memory — a tape without it speaks no data block's text.
   */
  readonly blobs: BlobStore | undefined
  /** Refs are observable: the outside world watches the tape grow. */
  onAppend?: (block: Block) => void

  private readonly store: BlockStore
  private readonly address: Address
  private readonly refStore: RefStore | undefined
  private readonly byHash = new Map<Hash, Block>()
  private readonly at = new Map<Hash, number>()

  constructor(store: BlockStore, address: Address, refStore?: RefStore, blobs?: BlobStore) {
    this.store = store
    this.address = address
    this.refStore = refStore
    this.blobs = blobs
    for (const b of store.load()) {
      // A verified hash proves self-consistency, not well-formedness: a
      // hostile line can hash correctly over a malformed body (type: 42,
      // parents: null) and crash a walk later. Refuse the shape first.
      if (
        typeof b?.hash !== 'string' ||
        !HEX64.test(b.hash) ||
        typeof b.type !== 'string' ||
        typeof b.by !== 'string' ||
        b.payload === undefined ||
        !Array.isArray(b.parents) ||
        b.parents.some((p) => typeof p !== 'string' || !HEX64.test(p))
      )
        throw new Error(`tape corrupt: a line is not a well-formed block`)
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
    assertJson(payload, 'payload')
    const body = { type, payload, by, parents }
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

  /** A block's tape position — append order, the tape's own arrow of time. */
  indexOf(hash: Hash): number | undefined {
    return this.at.get(hash)
  }

  /** The text a block speaks: a string payload, or a data block's decoded bytes. */
  text(at: Hash): string | undefined {
    const b = this.byHash.get(at)
    if (!b) return undefined
    if (typeof b.payload === 'string') return b.payload
    if (b.type !== 'data' || !this.blobs) return undefined
    const data = this.blobs.load(String(b.payload?.blob ?? ''))
    return data === undefined ? undefined : (utf8Decode(fromBase64(data)) ?? undefined)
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
    // Equal address = same canonical content: the address commits to the
    // whole body, so a full-width match IS the idempotent replay — a byte
    // comparison would falsely refuse a legally re-serialized copy
    // (stored key order is free, docs/block.md §7).
    if (this.byHash.has(b.hash)) return
    this.blocks.push(b)
    this.byHash.set(b.hash, b)
    this.at.set(b.hash, this.blocks.length - 1)
    // During load this only fills the map; the sidecar overlays it after.
    // A ref target that is not on the tape names nothing — a hostile line
    // must not point main at a hash no walk can reach.
    if (b.type === 'ref' && b.payload?.name != null && b.payload?.at != null) {
      const at = String(b.payload.at)
      if (this.byHash.has(at)) this.refs.set(String(b.payload.name), at)
    }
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

  /**
   * A named branch's head IS its ref (§2: the ref is the only mutable
   * thing — an instance caching a second copy of it is how two handles on
   * one name silently fork a line). Every handle reads the same head, so
   * concurrent writers stay coherent by construction; re-pointing the ref
   * is legitimately moving the branch (§9: any state is re-runnable).
   * Unnamed branches (callees) keep the instance tip — they have no ref.
   */
  get tip(): Hash | undefined {
    return this.name ? (this.tape.refs.get(this.name) ?? this._tip) : this._tip
  }

  /** Extend this branch: the new block's first parent is the branch's tip. */
  append(type: BlockType, payload: any, by: string): Block {
    const tip = this.tip // through the getter: a named branch writes onto its ref's head
    const b = this.tape.append(type, payload, by, tip ? [tip] : [])
    this.advance(b.hash)
    return b
  }

  /**
   * Merge another line into this one: first parent is our tip (the branch
   * continues), the second is the merged line's tip (content attached).
   */
  merge(type: BlockType, payload: any, by: string, from: Hash): Block {
    const tip = this.tip
    const b = this.tape.append(type, payload, by, tip ? [tip, from] : [from])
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
