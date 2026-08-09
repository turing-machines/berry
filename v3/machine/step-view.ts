import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import type { HeadName, RefName } from "../core/names.ts"
import type { Block } from "../core/block.ts"
import type { HeadState } from "../core/head.ts"
import type { AddressView } from "../core/address.ts"
import type { RecordSnapshot, RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { ContextSource } from "../aci/context.ts"

/**
 * StepView (§5): the captured RecordSnapshot plus facts committed by this
 * Step, earlier prepared blocks of the current atomic commit, and the narrow
 * Ref and Head predictions defined by call admission. Predictions hold
 * identities only, grant no authority and are replaced only by their matching
 * committed effects. Unrelated commits never enter the view.
 */
export class StepView implements AddressView, ContextSource {
  private readonly records: RecordStore
  private readonly blobs: BlobStore
  readonly snapshot: RecordSnapshot
  private readonly stepBlocks = new Map<BlockId, Block>()
  private readonly refOverlay = new Map<RefName, BlockId | null>()
  private readonly predictedHeads = new Set<HeadName>()

  constructor(records: RecordStore, blobs: BlobStore, snapshot: RecordSnapshot) {
    this.records = records
    this.blobs = blobs
    this.snapshot = snapshot
  }

  /** Register a block prepared or committed by this Step. */
  addBlock(block: Block): void {
    this.stepBlocks.set(block.id, block)
  }

  /** Speculative Ref overlay from an admitted sys_ref (§3): used only to
   * resolve later calls in the same output, never performing the operation. */
  overlayRef(name: RefName, target: BlockId | null): void {
    this.refOverlay.set(name, target)
  }

  /** An admitted sys_run reserves its deterministic HeadName as an open
   * predicted Head, so a later sys_send can be admitted in the same output. */
  predictHead(name: HeadName): void {
    this.predictedHeads.add(name)
  }

  isPredictedHead(name: HeadName): boolean {
    return this.predictedHeads.has(name)
  }

  getBlock = async (id: BlockId): Promise<Block | undefined> => {
    return this.stepBlocks.get(id) ?? (await this.records.getBlock(this.snapshot, id))
  }

  hasBlock = async (id: BlockId): Promise<boolean> => {
    return (await this.getBlock(id)) !== undefined
  }

  getRefTarget = async (name: RefName): Promise<BlockId | undefined> => {
    if (this.refOverlay.has(name)) {
      const overlaid = this.refOverlay.get(name)
      return overlaid === null ? undefined : overlaid
    }
    return (await this.records.getRef(this.snapshot, name))?.block
  }

  getHead = async (name: HeadName): Promise<HeadState | undefined> => {
    return this.records.getHead(this.snapshot, name)
  }

  async headExists(name: HeadName): Promise<boolean> {
    if (this.predictedHeads.has(name)) return true
    return (await this.getHead(name)) !== undefined
  }

  getBlobBytes = async (id: BlobId): Promise<Bytes | undefined> => {
    return this.blobs.get(id)
  }
}
