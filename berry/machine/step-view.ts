import { fault } from "../core/fault.ts"
import type { FaultError } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import type { HeadName, RefName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { BlockAddress } from "../core/address.ts"
import type { StoreModel } from "../core/store-model.ts"
import { natureOf } from "../mmi/result-render.ts"

/** §17 Priors 3/4: an unknown digest within two hex characters of
 * exactly one known block is a copy typo, answerable from the machine's
 * own knowledge — 64 hex characters make a near-collision astronomical.
 * The refusal names that block and its nature so the mend is one
 * re-send; it never resolves silently (a hash pin never heals a typo).
 * A live machine copied one digit wrong, read a bare dead end, decided
 * the digest path was impossible and hunted its own bytes through a
 * forty-block ritual. */
export const unknownBlockFault = (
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
  if (best === undefined || ambiguous) return fault("block_unknown", { block: miss })
  const nature = natureOf(read, best.block)
  return fault("block_unknown", {
    block: miss,
    nearest: { block: best.block, differs: best.differs, ...(nature === undefined ? {} : { nature }) },
    mend: "no block has this id; the nearest known one differs by the counted hex characters — a copy typo reads that way; re-send with the nearest id if it is the block you copied (a hash pin never heals a typo by itself)",
  })
}

/** What a head name means inside one Step: a committed state, or a Head an
 * admitted `sys_run` predicted (§8.2) — an identity only, no authority. */
export type HeadInView =
  | Readonly<{ kind: "committed"; state: HeadState }>
  | Readonly<{ kind: "reserved" }>

/**
 * StepView (§8.2): the captured RecordSnapshot plus this Step's settled
 * facts, earlier blocks of the current commit, and the narrow predictions
 * defined by call admission — a `sys_ref` overlay and `sys_run` reserved
 * Heads. Predictions hold identities only and are replaced only by their
 * matching committed effects; unrelated commits never enter the view.
 * Each Step captures one snapshot, and calls settle in emission order
 * extending only that view (§8.3) — the object is an ephemeral composer
 * companion, discarded with its Step.
 */
export class StepView {
  private readonly snapshot: StoreModel
  private readonly pending = new Map<string, Block>()
  private readonly refOverlay = new Map<RefName, BlockId | null>()
  private readonly reservedHeads = new Set<HeadName>()

  constructor(snapshot: StoreModel) {
    this.snapshot = snapshot
  }

  captured(): StoreModel {
    return this.snapshot
  }

  block(id: BlockId): Block | undefined {
    return this.pending.get(id) ?? this.snapshot.block(id)
  }

  /** Extend the view with a block this Step prepared or settled (§8.2). */
  addBlock(block: Block): void {
    this.pending.set(block.id, block)
  }

  /** §14.7: a valid `sys_ref` extends the speculative overlay so later
   * same-output calls resolve; null predicts a clear. */
  overlayRef(name: RefName, block: BlockId | null): void {
    this.refOverlay.set(name, block)
  }

  /** §14.7: an admitted `sys_run` reserves its predicted Head. */
  reserveHead(name: HeadName): void {
    this.reservedHeads.add(name)
  }

  headFor(name: HeadName): HeadInView | undefined {
    const committed = this.snapshot.head(name)
    if (committed !== undefined) return { kind: "committed", state: committed }
    return this.reservedHeads.has(name) ? { kind: "reserved" } : undefined
  }

  /** Resolve one address in this view (§8.1-2): a pin must exist, a ref
   * follows the overlay first and committed RefState beneath it. Both
   * refusals teach the mending act (§17 Priors 3): a near-miss digest
   * names the nearest known block, a dangling name names the gesture
   * that creates it. */
  resolveAddress(address: BlockAddress): BlockId {
    if ("block" in address) {
      if (this.block(address.block) === undefined) {
        throw unknownBlockFault((id) => this.block(id), this.knownIds(), address.block)
      }
      return address.block
    }
    const overlaid = this.refOverlay.get(address.ref)
    if (overlaid !== undefined) {
      if (overlaid === null) {
        throw fault("ref_unresolved", {
          ref: address.ref,
          mend: "this output cleared the name earlier — re-ref it or address the block by digest",
        }) // predicted clear
      }
      return overlaid
    }
    const committed = this.snapshot.ref(address.ref)
    if (committed === undefined) {
      throw fault("ref_unresolved", {
        ref: address.ref,
        mend: `nothing is named "${address.ref}" yet — sys_ref(name: "${address.ref}", address: "sha256:<digest>"; address omitted names this pass's assistant text) creates it; emitting that sys_ref before the dependent call in one output is enough (§8.3), then re-send this call`,
      })
    }
    return committed.block
  }

  private *knownIds(): Generator<BlockId> {
    for (const id of this.pending.keys()) yield id as BlockId
    yield* this.snapshot.blockIds()
  }
}
