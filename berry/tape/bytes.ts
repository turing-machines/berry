import type { Hash } from "./hash.ts"

/**
 * The byte plane (§3): large payloads beside the tape, addressed by the
 * same discipline — the address is the checksum, wrong bytes cannot be
 * served, identical payloads collapse. The tape holds descriptors (body
 * kind `bytes`); the plane holds the payloads, so closures stay light and
 * bytes stay durable before the referencing write.
 *
 * This is the port alone; the media live in adapters (memory, file).
 */
export interface Bytes {
  /** The write port, inverted (§2.1): it takes data and returns the
   * address. The tape's write is `append` because order is law there; the
   * plane has no order — the pair is plain write/read. */
  write(bytes: Uint8Array): Hash
  read(hash: Hash): Uint8Array
  has(hash: Hash): boolean
}
