import type { BlobId, Bytes } from "../../core/codec.ts"
import { blobIdForBytes } from "../../core/codec.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

/** Ephemeral BlobStore. Copies on put and get: no stored BlobId may observe
 * later mutation through an aliased buffer (§3). */
export class MemoryBlobs implements BlobStore {
  private readonly blobs = new Map<BlobId, Bytes>()

  async put(bytes: Bytes): Promise<BlobId> {
    const id = blobIdForBytes(bytes)
    if (!this.blobs.has(id)) this.blobs.set(id, bytes.slice())
    return id
  }

  async get(id: BlobId): Promise<Bytes | undefined> {
    const stored = this.blobs.get(id)
    return stored === undefined ? undefined : stored.slice()
  }
}
