import type { Hash } from "./hash.ts"
import type { Body, Chunk, Draft, Provenance } from "./block.ts"
import { draftOf } from "./block.ts"

/**
 * The leaf store: the physical adapter of the tape for raw byte blocks —
 * the leaves of chunk trees. Addressed by the same discipline (the
 * address is the checksum, wrong bytes cannot be served — the leaf store
 * verifies its own reads, having no port above it — identical leaves
 * collapse) and standing like records for M3: a descriptor that names a
 * leaf appends only when the leaf stands. There is no tombstone: a leaf
 * under a reachable descriptor cannot go missing; space is reclaimed only
 * by a re-root above and a collection of what no ref reaches.
 *
 * Streaming is the leaf's granularity: a payload is read and written one
 * leaf at a time, and a leaf is at most LEAF_BYTES — no byte range, no
 * stream port below the leaf. This is the port alone; the media live in
 * adapters (memory, file).
 */
export interface BlobStore {
  /** The write port, inverted: it takes a leaf and returns its address. */
  write(bytes: Uint8Array): Hash
  read(hash: Hash): Uint8Array
  has(hash: Hash): boolean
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

/**
 * The one composer of a payload's descriptor: the LEAVES write FIRST, cut
 * at LEAF_BYTES whatever the chunking of the incoming pieces (a whole
 * payload is one piece; a stream is many — the same leaves either way), and
 * the descriptor that names them is drafted last from their addresses —
 * durability before the referencing record, whoever spills. The media
 * type is the spiller's DECLARATION; the sink never sniffs.
 */
export const descriptorOf = async (
  blobs: BlobStore,
  pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  mediaType: string,
  provenance: Provenance,
): Promise<Draft> => {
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
  for await (const piece of pieces) {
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
  return draftOf({ kind: "bytes", mediaType, size, chunks }, provenance)
}

/** The payload of a descriptor, leaf by leaf, in order — the one reader;
 * a whole payload is concatBytes([...payloadOf(...)]). */
export function* payloadOf(blobs: Pick<BlobStore, "read">, body: Extract<Body, { kind: "bytes" }>): Iterable<Uint8Array> {
  for (const chunk of body.chunks) yield blobs.read(chunk.leaf)
}
