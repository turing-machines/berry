import type { BlobId, Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { fault } from "../../core/fault.ts"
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
    if (stored === undefined) return undefined
    // §5.3: a read RE-DECIDES identity — the reference adapter is held
    // to the same law every successor signs, so the portable suite can
    // witness it here too, never file-locally alone.
    if (CODEC.blobId(stored) !== (id as string)) throw fault("storage_corrupt", { blob: id })
    return stored.slice()
  }

  /** Test seam for the §5.3 suite witness: corrupt the stored bytes
   * behind one id — the read above must convict, never serve. */
  corrupt(id: BlobId): void {
    const stored = this.bytes.get(id)
    if (stored !== undefined) this.bytes.set(id, new Uint8Array([...stored].reverse()))
  }
}
