import { randomUUID } from "node:crypto"

import type { Block } from "../../core/block.ts"
import { BLOB_TYPE } from "../../core/block.ts"
import { decodeBlobRecord } from "../../core/blob.ts"
import type { BlobSizes, RecordCommit } from "../../core/store-model.ts"
import { StoreModel } from "../../core/store-model.ts"
import type { RecordSnapshot, RecordStore } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/** The sizes of every blob a commit's descriptors reference, gathered
 * before the pure fold runs (§5.9). Shared by every storage adapter. */
export const gatherBlobSizes = async (blocks: readonly Block[], blobs: BlobStore): Promise<BlobSizes> => {
  const sizes = new Map<string, number>()
  for (const block of blocks) {
    if (block.type !== BLOB_TYPE) continue
    const record = decodeBlobRecord(block.payload)
    if (sizes.has(record.blob)) continue
    const bytes = await blobs.get(record.blob)
    if (bytes !== undefined) sizes.set(record.blob, bytes.byteLength)
  }
  return sizes
}

/**
 * In-memory RecordStore: the StoreModel fold is the whole implementation.
 * Commits serialize through a promise chain, so each applies against the
 * settled model — one atomic commit at a time (§5.1).
 */
export class MemoryRecords implements RecordStore {
  /** §5.13: a memory store's life IS the instance — each one is its
   * own line. */
  readonly line: string = randomUUID()
  private model = StoreModel.empty()
  private queue: Promise<void> = Promise.resolve()
  private readonly blobs: BlobStore

  constructor(blobs: BlobStore) {
    this.blobs = blobs
  }

  async snapshot(): Promise<RecordSnapshot> {
    return this.model
  }

  commit(change: RecordCommit): Promise<void> {
    const turn = this.queue.then(async () => {
      const sizes = await gatherBlobSizes(change.blocks, this.blobs)
      this.model = this.model.apply(change, sizes)
    })
    this.queue = turn.catch(() => undefined)
    return turn
  }
}
