import { fault } from "../core/fault.ts"
import type { FaultError } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import type { HeadName, MapKey } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import type { MapEntry, MapView } from "../core/store.ts"
import { previewOf } from "../mmi/result-render.ts"

/** §8.3: the one code a set round may retry — a key can be stored by
 * another call of the same output; nothing else resolves by waiting. */
export const KEY_UNKNOWN = "key_unknown"

/** §17 Priors 3/4: an unknown digest within two hex characters of
 * exactly one known block is a copy typo, answerable from the machine's
 * own knowledge — 64 hex characters make a near-collision astronomical.
 * The refusal names that block and its preview so the hint is one
 * re-send; it never resolves silently (a hash pin never heals a typo).
 * A live machine copied one digit wrong, read a bare dead end, decided
 * the digest path was impossible and hunted its own bytes through a
 * forty-block ritual. */
const unknownBlockFault = (
  read: (id: BlockId) => Block | undefined,
  ids: Iterable<BlockId>,
  miss: BlockId,
): FaultError => {
  let best: Readonly<{ block: BlockId; differs: number }> | undefined
  let ambiguous = false
  for (const id of ids) {
    if (id.length !== miss.length || id === miss) continue
    let differs = 0
    for (let i = 0; i < id.length && differs <= 2; i += 1) if (id[i] !== miss[i]) differs += 1
    if (differs > 2) continue
    if (best === undefined || differs < best.differs) {
      best = { block: id, differs }
      ambiguous = false
    } else if (differs === best.differs) {
      ambiguous = true
    }
  }
  // §17 Priors: the far miss is not a typo — it is a digest SPELLED
  // FROM MEMORY (a live main invented one to forward its own words,
  // then curl-hunted the graph and sent the WRONG block to a caller).
  // The hint teaches the two real roads: copy an id from the record,
  // or just write the words — an answer delivers itself at rest.
  if (best === undefined || ambiguous) {
    return fault("block_unknown", {
      block: miss,
      hint:
        "no known block wears this id and none is near it — a digest is COPIED from the record, never spelled from memory; if the content is your own words, send them as literal text (and an answer to an ask needs no send at all: write the words and rest, the machine delivers them)",
    })
  }
  const preview = previewOf(read, best.block)
  return fault("block_unknown", {
    block: miss,
    nearest: { block: best.block, differs: best.differs, ...(preview === undefined ? {} : { preview }) },
    hint: "no block has this id; the nearest known one differs by the counted hex characters — a copy typo reads that way; re-send with the nearest id if it is the block you copied (a hash pin never heals a typo by itself)",
  })
}

/** What a head name means inside one Step: a committed state, or a Head an
 * admitted `sys_run` predicted (§8.2) — an identity only, no authority. */
export type HeadInView =
  | Readonly<{ kind: "committed"; state: HeadState }>
  | Readonly<{ kind: "reserved" }>

/**
 * StepView (§8.2): the captured RecordSnapshot with the head's folded
 * MapView, plus this Step's settled facts, earlier blocks of the
 * current commit, and the narrow predictions defined by call admission
 * — a `sys_store` overlay and `sys_run` reserved
 * Heads. Predictions hold identities only and are replaced only by their
 * matching committed effects; unrelated commits never enter the view.
 * Each Step captures one snapshot, and calls settle in emission order
 * extending only that view (§8.3) — the object is an ephemeral composer
 * companion, discarded with its Step.
 */
/** A predicted key entry as admission sees it — the block the key will
 * name; null predicts a clear (§8.1: an entry is always a block). */
export type KeyPrediction = BlockId | null

export class StepView {
  private readonly snapshot: RecordSnapshot
  private readonly store: MapView
  private readonly pending = new Map<string, Block>()
  private readonly keyOverlay = new Map<MapKey, KeyPrediction>()
  private readonly reservedHeads = new Set<HeadName>()
  /** §8.2/§14.7: which admission made each standing prediction — keyed by
   * the call's EMISSION INDEX, the machine's own positional identity,
   * because §8.3 set admission resolves before any call block mints and
   * a BlockId therefore cannot exist yet. Settlement maps an index back
   * to the minted block when it names a barrier. */
  private readonly keyPredictor = new Map<MapKey, number>()
  private readonly headPredictor = new Map<HeadName, number>()
  /** What each admission installed, for the exact undo when it ends
   * inert or re-admits (§8.3): overlay priors restore, predictor and
   * reservation entries it owns delete. */
  private readonly installed = new Map<
    number,
    (
      | Readonly<{ kind: "key"; key: MapKey; prior: KeyPrediction | undefined; priorBy: number | undefined }>
      | Readonly<{ kind: "head"; name: HeadName }>
    )[]
  >()
  /** The admission currently open, and the predictors it resolved through. */
  private at = 0
  private readonly consumed = new Set<number>()

  constructor(snapshot: RecordSnapshot, store: MapView = new Map()) {
    this.snapshot = snapshot
    this.store = store
  }

  /** §14.3: the same captured snapshot with an EMPTY standing map — a
   * BIRTH's attenuation authority: a fresh head's standing state is
   * empty, and its caller may construct it wider (the law's own
   * sentence — "only a freshly spawned head can hold a wider table"). */
  bareStanding(): StepView {
    return new StepView(this.snapshot)
  }

  block(id: BlockId): Block | undefined {
    return this.pending.get(id) ?? this.snapshot.block(id)
  }

  /** Extend the view with a block this Step prepared or settled (§8.2). */
  /** Pending blocks are NEVER rolled back — discardAdmission unwinds
   * predictions (keys, heads), not mints: a failed admission's minted
   * literal stays dormant here, unreachable (its id was never acked,
   * and models cannot guess digests) and never committed (commits
   * carry only an ADMITTED call's own minted list). */
  addBlock(block: Block): void {
    this.pending.set(block.id, block)
  }

  /** §14.7: a valid `sys_store` extends the speculative overlay so other
   * same-output calls resolve; null predicts a clear. The prediction
   * attributes to the open admission's index at once. */
  overlayKey(key: MapKey, prediction: KeyPrediction): void {
    this.log({ kind: "key", key, prior: this.keyOverlay.get(key), priorBy: this.keyPredictor.get(key) })
    this.keyOverlay.set(key, prediction)
    this.keyPredictor.set(key, this.at)
  }

  /** §14.7: an admitted `sys_run` reserves its predicted Head, attributed
   * to the open admission's index. */
  reserveHead(name: HeadName): void {
    this.log({ kind: "head", name })
    this.reservedHeads.add(name)
    this.headPredictor.set(name, this.at)
  }

  /** §14.7/§8.2/§8.3: an inert or re-admitting call predicts nothing —
   * exactly what its admission installed rolls back, so no dependent can
   * resolve through a barrier that will never run. */
  discardAdmission(at: number): void {
    for (const prediction of this.installed.get(at) ?? []) {
      if (prediction.kind === "key") {
        if (prediction.prior === undefined) this.keyOverlay.delete(prediction.key)
        else this.keyOverlay.set(prediction.key, prediction.prior)
        if (prediction.priorBy === undefined) this.keyPredictor.delete(prediction.key)
        else this.keyPredictor.set(prediction.key, prediction.priorBy)
      } else {
        this.reservedHeads.delete(prediction.name)
        this.headPredictor.delete(prediction.name)
      }
    }
    this.installed.delete(at)
  }

  /** One admission's scope: its emission index for attribution, and a
   * fresh dependency read. */
  beginAdmission(at: number): void {
    this.at = at
    this.consumed.clear()
  }

  /** §14.7: the same-output barriers this admission resolved through, as
   * emission indexes — a failed one terminalizes the dependent without
   * execution. */
  consumedBarriers(): readonly number[] {
    return [...this.consumed]
  }

  private log(entry: NonNullable<ReturnType<StepView["installed"]["get"]>>[number]): void {
    const entries = this.installed.get(this.at)
    if (entries === undefined) this.installed.set(this.at, [entry])
    else entries.push(entry)
  }

  headFor(name: HeadName): HeadInView | undefined {
    const committed = this.snapshot.head(name)
    if (committed !== undefined) return { kind: "committed", state: committed }
    if (!this.reservedHeads.has(name)) return undefined
    const by = this.headPredictor.get(name)
    if (by !== undefined) this.consumed.add(by)
    return { kind: "reserved" }
  }

  /** A pinned block must exist in the view; the near-miss teaching
   * (§17 Priors 3/4) answers a copy typo from the machine's own
   * knowledge. */
  resolveBlock(id: BlockId): BlockId {
    if (this.block(id) === undefined) {
      throw unknownBlockFault((read) => this.block(read), this.knownIds(), id)
    }
    return id
  }

  /** Resolve one key in this view (§8.1-2): the overlay first, the
   * head's folded map beneath it. Both refusals carry the hint
   * (§17 Priors 3): a dangling key names the gesture that stores it. */
  resolveKey(key: MapKey): BlockId {
    const overlaid = this.keyOverlay.get(key)
    if (overlaid !== undefined) {
      if (overlaid === null) {
        throw fault(KEY_UNKNOWN, {
          key,
          hint: "this output cleared the key — store it again, or load another",
        }) // predicted clear
      }
      const by = this.keyPredictor.get(key)
      if (by !== undefined) this.consumed.add(by) // §14.7: the resolution rode a prediction
      return overlaid
    }
    const committed: MapEntry | undefined = this.store.get(key)
    if (committed === undefined) {
      // §17 Priors: the hint names the NEAREST lying road first — a live
      // model asked for a filename it had just written, and a hint that
      // only taught "store this key" sent it into prose surrender while
      // the write result's files entry held the loadable block id.
      throw fault(KEY_UNKNOWN, {
        key,
        hint:
          `nothing is stored under "${key}" — the MAP region lists what stands. ` +
          `Content a result already names loads by its block id (a write result's files entry: sys_load that "sha256:…" id); ` +
          `to make this key stand, sys_store(key: "${key}", value: the content, a sha256:… id, or a standing key) — same output is enough (§8.3)`,
      })
    }
    return committed.block
  }

  private *knownIds(): Generator<BlockId> {
    for (const id of this.pending.keys()) yield id as BlockId
    yield* this.snapshot.blockIds()
  }
}
