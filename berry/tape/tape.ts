import type { Hash } from "./hash.ts"
import { mintHash } from "./hash.ts"

/**
 * The tape (§1, §3): one memory, append-only. The write port is inverted —
 * it takes bytes and returns the address; overwriting does not exist as an
 * operation (§12.1). The read port is self-verifying: bytes are re-hashed
 * and compared on the way out. Tape order is machine time (§2.4).
 *
 * This is the port alone; the media live in adapters (memory, file).
 */
export interface Tape {
  append(bytes: Uint8Array): Hash
  read(hash: Hash): Uint8Array
  scan(after?: Hash): Iterable<Hash>
}

/** The read law, spelled at the port: wrong bytes cannot be served —
 * every medium verifies through this one gate. */
export const verifyServed = (hash: Hash, bytes: Uint8Array): Uint8Array => {
  if (mintHash(bytes) !== hash) throw new Error(`tape: bytes no longer hash to ${hash}`)
  return bytes
}
