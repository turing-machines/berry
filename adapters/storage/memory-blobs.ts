import type { BlobId, Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/** In-memory BlobStore: copies on put and get, so no stored blob observes
 * later mutation (§2.6, §5.3). Re-admission is idempotent. */
export class MemoryBlobs implements BlobStore {
  private readonly bytes = new Map<string, Bytes>()

  async put(bytes: Bytes): Promise<BlobId> {
    const id = CODEC.blobId(bytes)
    if (!this.bytes.has(id)) this.bytes.set(id, bytes.slice())
    return id
  }

  async get(id: BlobId): Promise<Bytes | undefined> {
    const stored = this.bytes.get(id)
    return stored === undefined ? undefined : stored.slice()
  }
}
