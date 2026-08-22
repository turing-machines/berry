import type { Hash } from "./hash.ts"
import type { Body, Chunk, Draft, Provenance } from "./block.ts"
import { draftOf } from "./block.ts"

/**
 * The leaf store: the physical adapter of the tape for raw byte blocks —
 * the leaves of chunk trees. Addressed by the same discipline (the
 * address is the checksum, wrong bytes cannot be served, identical leaves
 * collapse) and standing like records for M3: a descriptor that names a
 * leaf appends only when the leaf stands. There is no tombstone: a leaf
 * under a reachable descriptor cannot go missing; space is reclaimed only
 * by a re-root above and a collection of what no ref reaches.
 *
 * This is the port alone; the media live in adapters (memory, file).
 */
export interface BlobStore {
  /** The write port, inverted: it takes a leaf and returns its address. */
  write(bytes: Uint8Array): Hash
  read(hash: Hash): Uint8Array
  has(hash: Hash): boolean
  /** The streaming outlet of one leaf, optionally a half-open byte range. */
  readRange(hash: Hash, start?: number, end?: number): AsyncIterable<Uint8Array>
}

/** The leaf size — one chunk of a payload; a payload larger than this is a
 * chunk tree of several leaves (IPFS's default, a node that fits any window). */
export const LEAF_BYTES = 256 * 1024

/** One splice of chunked bytes into a whole payload. */
export const concatBytes = (chunks: readonly Uint8Array[]): Uint8Array => {
  const whole = new Uint8Array(chunks.reduce((sum, held) => sum + held.length, 0))
  let at = 0
  for (const held of chunks) {
    whole.set(held, at)
    at += held.length
  }
  return whole
}

const descriptor = (chunks: readonly Chunk[], size: number, mediaType: string, provenance: Provenance): Draft =>
  draftOf({ kind: "bytes", mediaType, size, chunks }, provenance)

/** The composing half of the leaf law, stated once: the LEAVES write
 * FIRST, and the descriptor that names them is drafted from their
 * addresses — durability before the referencing record, whoever spills.
 * The media type is the spiller's DECLARATION; the sink never sniffs. */
export const descriptorOf = (blobs: BlobStore, payload: Uint8Array, mediaType: string, provenance: Provenance): Draft => {
  const chunks: Chunk[] = []
  for (let at = 0; at < payload.length; at += LEAF_BYTES) {
    const leaf = payload.subarray(at, Math.min(payload.length, at + LEAF_BYTES))
    chunks.push({ leaf: blobs.write(leaf), size: leaf.length })
  }
  return descriptor(chunks, payload.length, mediaType, provenance)
}

/** The streaming intake: chunks stream in of any size, leaves of LEAF_BYTES
 * come out, the descriptor last — a video never stands whole in memory. */
export const descriptorOfStream = async (blobs: BlobStore, stream: AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance): Promise<Draft> => {
  const chunks: Chunk[] = []
  let pending: Uint8Array[] = []
  let pendingSize = 0
  let size = 0
  const flush = (): void => {
    if (pendingSize === 0) return
    const leaf = concatBytes(pending)
    chunks.push({ leaf: blobs.write(leaf), size: leaf.length })
    pending = []
    pendingSize = 0
  }
  for await (const piece of stream) {
    let at = 0
    while (at < piece.length) {
      const take = Math.min(piece.length - at, LEAF_BYTES - pendingSize)
      pending.push(piece.subarray(at, at + take))
      pendingSize += take
      size += take
      at += take
      if (pendingSize === LEAF_BYTES) flush()
    }
  }
  flush()
  return descriptor(chunks, size, mediaType, provenance)
}

/** The payload of a descriptor, streamed leaf by leaf, in order. */
export async function* payloadOf(blobs: BlobStore, body: Extract<Body, { kind: "bytes" }>): AsyncIterable<Uint8Array> {
  for (const chunk of body.chunks) for await (const piece of blobs.readRange(chunk.leaf)) yield piece
}

/** The payload of a descriptor, whole, in memory. */
export const readPayload = (blobs: BlobStore, body: Extract<Body, { kind: "bytes" }>): Uint8Array =>
  concatBytes(body.chunks.map((chunk) => blobs.read(chunk.leaf)))
