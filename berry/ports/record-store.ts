import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import type { HeadName, RefName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { RefState } from "../core/ref.ts"
import type { RecordCommit, StoreModel } from "../core/store-model.ts"

/**
 * The record port (§5). A snapshot exposes one complete commit boundary
 * (§5.4) and is exactly an immutable StoreModel — it carries no paths,
 * handles, transactions or adapter errors (§5.10). Adapter failures
 * surface as common storage faults at this port.
 */
export type RecordSnapshot = StoreModel

export interface RecordStore {
  snapshot(): Promise<RecordSnapshot>
  getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined>
  getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined>
  getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined>
  listHeads(at: RecordSnapshot): AsyncIterable<HeadState>
  commit(change: RecordCommit): Promise<void>
}
