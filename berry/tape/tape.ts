import type { Hash } from "./hash.ts"
import { addressOf } from "./hash.ts"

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
  /** The scan IS the order (§2.4: tape order is machine time), readable
   * by position — the fold's checkpoint resumes from where it stood
   * instead of re-walking history it already holds. */
  scan(): readonly Hash[]
}

/** The read law, written at the port: wrong bytes cannot be served —
 * every medium verifies through this one gate. */
export const verifyRead = (hash: Hash, bytes: Uint8Array): Uint8Array => {
  if (addressOf(bytes) !== hash) throw new Error(`tape: bytes no longer hash to ${hash}`)
  return bytes
}
