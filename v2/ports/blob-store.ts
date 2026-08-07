import type { BlobId } from '../core/block.ts'
import type { Bytes } from '../core/codec.ts'

export interface BlobStore {
  put(bytes: Bytes): Promise<BlobId>
  get(id: BlobId): Promise<Bytes | undefined>
}
