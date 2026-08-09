import type { JsonValue } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlobId, BlockId, Bytes } from "./codec.ts"
import { CODEC } from "./codec.ts"
import { Block, BLOB_TYPE } from "./block.ts"
import { decodeBlobRecord } from "./blob.ts"
import { closureOf } from "./graph.ts"

const utf8 = new TextEncoder()
const utf8strict = new TextDecoder("utf-8", { fatal: true })
const NEWLINE = 0x0a

/**
 * Bundle — the byte form of a closure (§5.6). A pure restatement with
 * zero facts of its own: canonical block lines in closure order, one
 * empty line, then each distinct blob's bytes in first-descriptor order.
 * Every framing fact derives from the blocks themselves — sizes from
 * descriptors (§3.7), identities from ids, even the codec version from
 * inside every id (§4.5) — so the form carries no count, no manifest and
 * no header, and a hole, a reorder, a byte flip, a truncation or a
 * trailing byte is undecodable rather than a smaller bundle.
 */

/** The blob region derives from the blocks alone: each distinct BlobId
 * once, at its first descriptor, sized by it. Descriptors of one blob
 * that disagree on size make the framing ambiguous and fault (§3.7
 * admission would have refused one of them anyway). */
const blobPlan = (blocks: readonly Block[]): readonly Readonly<{ blob: BlobId; size: number }>[] => {
  const plan: Array<{ blob: BlobId; size: number }> = []
  const sized = new Map<string, number>()
  for (const block of blocks) {
    if (block.type !== BLOB_TYPE) continue
    const record = decodeBlobRecord(block.payload)
    const prior = sized.get(record.blob)
    if (prior === undefined) {
      sized.set(record.blob, record.size)
      plan.push({ blob: record.blob, size: record.size })
    } else if (prior !== record.size) {
      throw fault("bundle_undecodable", {
        expected: `one size for ${record.blob}`,
        observed: [prior, record.size],
      })
    }
  }
  return plan
}

const lineOf = (block: Block): string =>
  CODEC.text({
    id: block.id,
    type: block.type,
    payload: block.payload,
    provenance: { kind: block.provenance.kind, data: block.provenance.data },
    parents: [...block.parents],
  })

export const encodeBundle = async (
  read: (id: BlockId) => Block | undefined,
  blobBytes: (id: BlobId) => Promise<Bytes | undefined>,
  roots: readonly BlockId[],
): Promise<Bytes> => {
  const blocks = closureOf(read, roots)
  if (blocks.length === 0) {
    throw fault("bundle_empty", { expected: "at least one root", mend: "a bundle exists to carry a closure" })
  }
  const parts: Bytes[] = blocks.map((block) => utf8.encode(lineOf(block) + "\n"))
  parts.push(utf8.encode("\n"))
  for (const entry of blobPlan(blocks)) {
    const bytes = await blobBytes(entry.blob)
    if (bytes === undefined) throw fault("blob_bytes_missing", { blob: entry.blob })
    parts.push(bytes)
  }
  const out = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

/** Roots are a view, not data (§5.6): the blocks no other block in the
 * closure names as a parent, in closure order. */
export const rootsOf = (blocks: readonly Block[]): readonly BlockId[] => {
  const named = new Set<string>()
  for (const block of blocks) for (const parent of block.parents) named.add(parent)
  return blocks.filter((block) => !named.has(block.id)).map((block) => block.id)
}

export const decodeBundle = (
  bytes: Bytes,
): Readonly<{ blocks: readonly Block[]; blobs: readonly Readonly<{ blob: BlobId; bytes: Bytes }>[] }> => {
  const blocks: Block[] = []
  const seen = new Set<string>()
  let offset = 0
  for (;;) {
    const newline = bytes.indexOf(NEWLINE, offset)
    if (newline === -1) {
      throw fault("bundle_undecodable", { expected: "an empty line ending the block region", observed: "end of bytes" })
    }
    if (newline === offset) {
      offset = newline + 1
      break
    }
    let value: JsonValue
    try {
      value = JSON.parse(utf8strict.decode(bytes.subarray(offset, newline))) as JsonValue
    } catch {
      throw fault("bundle_undecodable", { expected: "a canonical block line", observed: `undecodable text at byte ${offset}` })
    }
    const block = Block.verify(value) // recomputes the id — a flipped byte faults here
    if (seen.has(block.id)) {
      throw fault("bundle_undecodable", { expected: "each block once", observed: block.id })
    }
    for (const parent of block.parents) {
      if (!seen.has(parent)) {
        throw fault("bundle_undecodable", {
          expected: "a parent-closed, topologically ordered closure",
          observed: `parent ${parent} of ${block.id} not earlier in the bundle`,
        })
      }
    }
    seen.add(block.id)
    blocks.push(block)
    offset = newline + 1
  }
  if (blocks.length === 0) {
    throw fault("bundle_empty", { expected: "at least one block before the empty line" })
  }
  const blobs: Array<{ blob: BlobId; bytes: Bytes }> = []
  for (const entry of blobPlan(blocks)) {
    const end = offset + entry.size
    if (end > bytes.byteLength) {
      throw fault("bundle_undecodable", {
        expected: `${entry.size} bytes for ${entry.blob}`,
        observed: `${bytes.byteLength - offset} remaining`,
      })
    }
    const slice = bytes.slice(offset, end)
    if (CODEC.blobId(slice) !== entry.blob) {
      throw fault("bundle_undecodable", { expected: entry.blob, observed: "bytes hashing elsewhere" })
    }
    blobs.push({ blob: entry.blob, bytes: slice })
    offset = end
  }
  if (offset !== bytes.byteLength) {
    throw fault("bundle_undecodable", {
      expected: "the exact end after the last blob",
      observed: `${bytes.byteLength - offset} trailing bytes`,
    })
  }
  return { blocks, blobs }
}
