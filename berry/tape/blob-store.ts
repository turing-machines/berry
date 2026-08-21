import type { Hash } from "./hash.ts"
import type { Draft, Provenance } from "./block.ts"
import { draftOf } from "./block.ts"

/**
 * The blob store (§3): large payloads beside the tape, addressed by the
 * same discipline — the address is the checksum, wrong bytes cannot be
 * served, identical payloads collapse. The tape holds descriptors (body
 * kind `bytes`); the blob store holds the payloads, so closures stay light and
 * bytes stay durable before the referencing write.
 *
 * This is the port alone; the media live in adapters (memory, file).
 */
export interface BlobStore {
  /** The write port, inverted (§2.1): it takes data and returns the
   * address. The tape's write is `append` because order is law there; the
   * blob store has no order — the pair is plain write/read. */
  write(bytes: Uint8Array): Hash
  read(hash: Hash): Uint8Array
  has(hash: Hash): boolean
  /** The streaming intake: chunks stream in, the address comes out — the
   * SAME address law as write (one digest, addressStream), for payloads that
   * must never stand whole in memory (video, archives). The payload is
   * durable before the address returns, exactly as write promises. */
  writeStream(chunks: AsyncIterable<Uint8Array>): Promise<Hash>
  /** The streaming outlet: the payload streams out, optionally a half-open
   * byte range [start, end) — the road a video rides. A range cannot
   * re-derive the address, so partial integrity idles on the write law
   * (bytes claim their digest-named place atomically and never mutate);
   * the whole-payload road (read) re-decides identity as ever. */
  readRange(hash: Hash, start?: number, end?: number): AsyncIterable<Uint8Array>
}

/** The tombstone (§9): erasure is the death of a key — a descriptor
 * whose payload no longer answers stands as its grave. One diagnostic,
 * wherever a dead key is met: the tool calls' fault and the endpoint's 410
 * speak it alike. */
export const TOMBSTONE = "the payload's key is dead; the descriptor stands as its tombstone"

/** The blob store law's composing half, stated once (§3): the payload writes
 * FIRST, and the descriptor that names it is drafted from the address —
 * durability before the referencing record, whoever spills. The media
 * type is the spiller's DECLARATION; the sink never sniffs. */
export const descriptorOf = (blobs: BlobStore, payload: Uint8Array, mediaType: string, provenance: Provenance): Draft =>
  draftOf({ kind: "bytes", blob: blobs.write(payload), mediaType, size: payload.length }, provenance)

/** One splice of chunked bytes into a whole payload — the drains and the
 * in-memory stream share this notation. */
export const concatBytes = (chunks: readonly Uint8Array[]): Uint8Array => {
  const whole = new Uint8Array(chunks.reduce((sum, held) => sum + held.length, 0))
  let at = 0
  for (const held of chunks) {
    whole.set(held, at)
    at += held.length
  }
  return whole
}
