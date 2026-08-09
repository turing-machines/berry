import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import type { HeadName, RefName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { BlockAddress } from "../core/address.ts"
import type { StoreModel } from "../core/store-model.ts"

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
   * follows the overlay first and committed RefState beneath it. */
  resolveAddress(address: BlockAddress): BlockId {
    if ("block" in address) {
      if (this.block(address.block) === undefined) {
        throw fault("block_unknown", { block: address.block })
      }
      return address.block
    }
    const overlaid = this.refOverlay.get(address.ref)
    if (overlaid !== undefined) {
      if (overlaid === null) throw fault("ref_unresolved", { ref: address.ref }) // predicted clear
      return overlaid
    }
    const committed = this.snapshot.ref(address.ref)
    if (committed === undefined) throw fault("ref_unresolved", { ref: address.ref })
    return committed.block
  }
}
