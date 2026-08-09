import type { BlobId, Bytes } from "../core/codec.ts"

/**
 * Immutable addressed bytes (§3). BlobStore is machine memory, not a
 * peripheral namespace (§7). `Bytes` is a transient boundary carrier: the
 * port either transfers exclusive ownership or copies before retaining, and
 * reads return a fresh copy or an immutable view — no stored BlobId may
 * observe later mutation through an aliased buffer.
 */
export interface BlobStore {
  put(bytes: Bytes): Promise<BlobId>
  get(id: BlobId): Promise<Bytes | undefined>
}
