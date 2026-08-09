import type { BlobId, Bytes } from "../core/codec.ts"

/**
 * The blob port (§5): immutable addressed bytes. `Bytes` is a transient
 * boundary carrier (§2.6) — every put copies before retaining, every get
 * returns a fresh copy or immutable view, and no stored blob observes
 * later mutation.
 */
export interface BlobStore {
  put(bytes: Bytes): Promise<BlobId>
  get(id: BlobId): Promise<Bytes | undefined>
}
