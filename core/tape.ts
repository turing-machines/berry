import type { Block, BlockBody, BlockType, Hash } from './block.ts'
import { fromBase64, utf8Decode } from './bytes.ts'
import type { Address, BlobStore, BlockStore, RegisterStore, TapeReader } from './ports.ts'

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
 * continuation of the block's own trajectory (§3 of the concept).
 *
 * Rust: struct Tape { blocks, by_hash, refs } + impl TapeReader.
 */
export class Tape implements TapeReader {
  /** The record, mutable to the owner alone: append pushes here. */
  private readonly log: Block[] = []
  /** The record as every reader sees it — append-only BY TYPE: a push through any holder of a Tape refuses to compile; the one lawful write is append. */
  readonly blocks: readonly Block[] = this.log
  /**
   * Durable names — tape CONTENT, never state: every 'ref' block binds one,
   * and the table here is nothing but the replay of those blocks, rebuilt
   * from the log at every load. Nothing else writes it — readonly BY TYPE
   * to every holder; the replay writes through the owner's own alias.
   */
  private readonly _names = new Map<string, Hash>()
  readonly names: ReadonlyMap<string, Hash> = this._names
  /**
   * The heads of named lines — with the coverage below, the machine's ONLY
   * mutable state, persisted through the RegisterStore like
   * .git/refs/heads. A head moves exclusively by its line's own advance:
   * no block type, no systool, no name gesture can express moving one —
   * the two concepts share a table nowhere.
   */
  private readonly _heads = new Map<string, Hash>()
  readonly heads: ReadonlyMap<string, Hash> = this._heads
  /**
   * The coverage: per line, the newest block of its own line it has
   * ANSWERED FOR — a register beside the heads. It advances one exchange
   * per turn, never past unanswered mail (§10 of the concept), and only
   * when a turn ENDS — a turn a crash cut short left its input unseen,
   * so the next start replays it from the tape. Persisted so a restart
   * never re-earns a turn over a line already covered. (Not sight: the
   * perception organ is aci/focus.ts — a crashed turn may have SEEN mail
   * in its window, and this register did not move.)
   */
  private readonly _coverage = new Map<string, Hash>()
  /**
   * The leash: peripheral processes still owing their exit's delivery —
   * each name to its call site, a register beside the heads and the
   * coverage. A code spawn is leashed here; only the delivery LANDING ON
   * THE TAPE releases it, so a restart re-opens whatever remains. At
   * least once, never a lost reply: a crash between the delivery and the
   * release costs one redundant delivery, never a promise the tape
   * cannot keep. (Stepped lines need no leash: their debt is unseen
   * input past their coverage, replayed from the tape itself.)
   */
  private readonly _leash = new Map<string, Hash>()
  readonly leash: ReadonlyMap<string, Hash> = this._leash
  /**
   * Bytes beside the blocks: data blocks reference into it by hash. Part of
   * the tape's memory — a tape without it speaks no data block's text.
   */
  readonly blobs: BlobStore | undefined
  /** The tape is observable: the outside world watches it grow. */
  onAppend?: (block: Block) => void

  private readonly store: BlockStore
  private readonly address: Address
  private readonly registers: RegisterStore | undefined
  private readonly byHash = new Map<Hash, Block>()
  private readonly at = new Map<Hash, number>()

  constructor(store: BlockStore, address: Address, registers?: RegisterStore, blobs?: BlobStore) {
    this.store = store
    this.address = address
    this.registers = registers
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
    const regs = registers?.load()
    for (const [name, at] of Object.entries(regs?.heads ?? {})) {
      if (this.byHash.has(at)) this._heads.set(name, at)
    }
    for (const [name, at] of Object.entries(regs?.coverage ?? {})) {
      if (typeof at === 'string' && this.byHash.has(at)) this._coverage.set(name, at)
    }
    for (const [name, at] of Object.entries(regs?.leash ?? {})) {
      if (typeof at === 'string' && this.byHash.has(at)) this._leash.set(name, at)
    }
  }

  /**
   * Move a head; persisted immediately. Lawful writers: a named Line's
   * own advance (and its constructor registering an opened line) — an
   * adapter READS heads, never moves one; the operator's reset re-derives
   * them from the log instead.
   */
  setHead(name: string, at: Hash): void {
    this._heads.set(name, at)
    this.persist()
  }

  /**
   * Retire a head: the line is closed — it will never advance again. A
   * head is the machine's promise that a line may still move; keeping one
   * for a finished line is a lie in the register file. The line itself is
   * content, forever: blocks stay, and a closing ref re-binds the name to
   * the finished tip before the head goes.
   */
  dropHead(name: string): void {
    // The coverage retires with the head: coverage belongs to a line that
    // may still advance, and a closed line never will.
    const had = this._heads.delete(name)
    const eyed = this._coverage.delete(name)
    if (had || eyed) this.persist()
  }

  /** A line's coverage — the newest block of its own line it has answered for. */
  coverageOf(line: string): Hash | undefined {
    return this._coverage.get(line)
  }

  /** Move a line's coverage; persisted immediately, beside the heads. */
  setCoverage(line: string, at: Hash): void {
    this._coverage.set(line, at)
    this.persist()
  }

  /** Record a run in flight; persisted immediately, beside the heads. */
  setLeash(name: string, site: Hash): void {
    this._leash.set(name, site)
    this.persist()
  }

  /** Clear a run whose delivery is on the tape; persisted immediately. */
  dropLeash(name: string): void {
    if (this._leash.delete(name)) this.persist()
  }

  private persist(): void {
    this.registers?.save({
      heads: Object.fromEntries(this.heads),
      ...(this._coverage.size ? { coverage: Object.fromEntries(this._coverage) } : {}),
      ...(this._leash.size ? { leash: Object.fromEntries(this._leash) } : {}),
    })
  }

  /**
   * Append a block. Parents are explicit and ordered: parents[0] must be the
   * tip of the trajectory this block continues — the first-parent law is
   * Line's to enforce, and every line writer goes through one; this raw
   * door exists for the parentless roots boot lays (data blocks with no
   * line), and a caller here owes the law itself. Every parent must be ON
   * the tape: a dangling edge would silently truncate every walk through
   * it — refused at the write, at the cause.
   */
  append(type: BlockType, payload: any, by: string, parents: Hash[]): Block {
    assertJson(payload, 'payload')
    for (const p of parents)
      if (!this.byHash.has(p)) throw new Error(`parent ${p} is not on the tape — a block cannot continue what does not exist`)
    const body = { type, payload, by, parents }
    const block: Block = { hash: this.address(body), ...body }
    this.index(block)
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
  *trajectory(from?: Hash): Generator<Block> {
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
    this.log.push(b)
    this.byHash.set(b.hash, b)
    this.at.set(b.hash, this.blocks.length - 1)
    // A ref block binds a durable name — content, replayed here at load and
    // at append alike. A target that is not on the tape names nothing — a
    // hostile line must not bind a name to a hash no walk can reach.
    if (b.type === 'ref' && b.payload?.name != null && b.payload?.at != null) {
      const at = String(b.payload.at)
      if (this.byHash.has(at)) this._names.set(String(b.payload.name), at)
    }
  }
}

/**
 * A line: the LIVE end of a trajectory — a mutable tip over the immutable
 * tape, the head plus the pen that advances it. The trajectory is the
 * walked record (tape.trajectory: blocks as waypoints, forking at call
 * sites, converging at merges, eternal); the line is the living thing at
 * its tip — what attention steps, what words land on, what closes. The
 * only mutable thing in the machine. Appending through a Line is what
 * guarantees the first-parent rule. A named line persists its head in the
 * head table on every advance, so a restart resumes exactly there; unnamed
 * lines (tool calls) are ephemeral — a crash strands their blocks as
 * harmless orphans while the named line stays intact.
 *
 * Rust: struct Line<'t> { tape: &'t mut Tape, tip: Option<Hash>, name: Option<String> }.
 */
export class Line {
  readonly tape: Tape
  readonly name: string | undefined
  private _tip: Hash | undefined

  constructor(tape: Tape, tip?: Hash, name?: string) {
    this.tape = tape
    this._tip = tip
    this.name = name
    // OPENING a line lays its head; a handle on a line that already has
    // one never moves it — a head moves only by its line's own steps
    // (advance), and a constructor that re-pointed heads made every
    // stale-tipped handle a silent rewind.
    if (name && tip && !tape.heads.has(name)) tape.setHead(name, tip)
  }

  /**
   * A named line's tip IS its head (§2: the head is the only mutable
   * thing — an instance caching a second copy of it is how two handles on
   * one name silently fork a line). Every handle reads the same head, so
   * concurrent writers stay coherent by construction; only the operator's
   * reset re-points one from outside (§9: any state is re-runnable).
   * Unnamed lines (callees) keep the instance tip — they have no head.
   */
  get tip(): Hash | undefined {
    return this.name ? (this.tape.heads.get(this.name) ?? this._tip) : this._tip
  }

  /** Extend this line's trajectory: the new block's first parent is the tip. */
  append(type: BlockType, payload: any, by: string): Block {
    const tip = this.tip // through the getter: a named line writes onto its ref's head
    const b = this.tape.append(type, payload, by, tip ? [tip] : [])
    this.advance(b.hash)
    return b
  }

  /**
   * Merge another trajectory into this line: first parent is our tip (the
   * trajectory continues), the second is the merged trajectory's tip
   * (content attached). A line with no tip yet has nothing to continue —
   * merging onto it would make the FOREIGN tip this line's own ancestor,
   * conflating two trajectories; refused at the write.
   */
  merge(type: BlockType, payload: any, by: string, from: Hash): Block {
    const tip = this.tip
    if (!tip) throw new Error('a merge continues a line — this line has no tip yet')
    const b = this.tape.append(type, payload, by, [tip, from])
    this.advance(b.hash)
    return b
  }

  /** A new, unnamed line forked at a block: a fresh trajectory branching off the record. Free, like git. */
  fork(at: Hash): Line {
    return new Line(this.tape, at)
  }

  private advance(to: Hash): void {
    this._tip = to
    if (this.name) this.tape.setHead(this.name, to)
  }
}
