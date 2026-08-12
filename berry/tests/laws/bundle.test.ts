import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlobId, BlockId, Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"
import { encodeBundle, decodeBundle, measureBundle } from "../../core/bundle.ts"

const utf8 = new TextEncoder()
const provenance = { kind: "machine", data: null }

const descriptor = (blob: BlobId, mediaType: string, size: number): Block =>
  Block.create({ type: BLOB_TYPE, payload: { blob, mediaType, size }, provenance, parents: [] })

const bytesX = utf8.encode("shared blob bytes X")
const bytesY = utf8.encode("blob bytes Y")
const xId = CODEC.blobId(bytesX)
const yId = CODEC.blobId(bytesY)
const dX1 = descriptor(xId, "text/plain", bytesX.byteLength)
const dX2 = descriptor(xId, "application/octet-stream", bytesX.byteLength) // §3.7: two descriptors, one blob
const dY = descriptor(yId, "text/plain", bytesY.byteLength)
const root = Block.create({
  type: MESSAGE_TYPE,
  payload: {
    role: "user",
    parts: [
      { kind: "block", block: dX1.id },
      { kind: "block", block: dX2.id },
      { kind: "block", block: dY.id },
    ],
  } as JsonValue,
  provenance,
  parents: [dX1.id, dX2.id, dY.id],
})
const byId = new Map<BlockId, Block>([dX1, dX2, dY, root].map((b) => [b.id, b]))
const blobMap = new Map<BlobId, Bytes>([
  [xId, bytesX],
  [yId, bytesY],
])
const read = (id: BlockId): Block | undefined => byId.get(id)
const blobBytes = async (id: BlobId): Promise<Bytes | undefined> => blobMap.get(id)

const undecodable = (e: unknown): boolean => isFault(e)

test("§5.6 the byte form restates the closure exactly: round-trip, blob dedup, re-encode from the decoded value alone", async () => {
  const bytes = await encodeBundle(read, blobBytes, [root.id])
  const decoded = decodeBundle(bytes)
  assert.deepEqual(
    decoded.blocks.map((b) => b.id),
    [dX1.id, dX2.id, dY.id, root.id], // closure order, parents first
  )
  assert.deepEqual(
    decoded.blobs.map((e) => e.blob),
    [xId, yId], // one occurrence per distinct blob despite two descriptors
  )
  assert.deepEqual(decoded.blobs[0]?.bytes, bytesX)
  assert.deepEqual(decoded.blobs[1]?.bytes, bytesY)
  // nothing but the decoded value re-encodes to the identical bytes
  const blocks = new Map(decoded.blocks.map((b) => [b.id, b]))
  const blobs = new Map(decoded.blobs.map((e) => [e.blob, e.bytes]))
  const again = await encodeBundle(
    (id) => blocks.get(id),
    async (id) => blobs.get(id),
    [root.id],
  )
  assert.deepEqual(again, bytes)
})

test("§5.6 every byte is load-bearing: any flip, truncation or trailing byte is undecodable", async () => {
  const bytes = await encodeBundle(read, blobBytes, [root.id])
  assert.ok(decodeBundle(bytes)) // the unmutated form decodes
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const flipped = new Uint8Array(bytes)
    flipped[i] = flipped[i]! ^ 0x01
    assert.throws(() => decodeBundle(flipped), undecodable, `a flip at byte ${i} decoded`)
  }
  assert.throws(() => decodeBundle(bytes.slice(0, -1)), undecodable)
  const trailing = new Uint8Array(bytes.byteLength + 1)
  trailing.set(bytes, 0)
  assert.throws(() => decodeBundle(trailing), undecodable)
})

test("§5.6 a hole or a reorder is not a smaller bundle", async () => {
  const bytes = await encodeBundle(read, blobBytes, [root.id])
  const text = new TextDecoder().decode(bytes)
  const cut = text.indexOf("\n\n")
  const lines = text.slice(0, cut).split("\n")
  const blobRegion = text.slice(cut + 2)
  const rebuild = (edited: readonly string[]): Bytes => utf8.encode(edited.join("\n") + "\n\n" + blobRegion)
  assert.throws(() => decodeBundle(rebuild([lines[0]!, lines[1]!, lines[3]!])), undecodable) // dY removed: root's parent has a hole
  assert.throws(() => decodeBundle(rebuild([lines[3]!, lines[1]!, lines[2]!, lines[0]!])), undecodable) // root first: order broken
})

test("§5.6/§10.14 the export's gauge: the measure states exactly what the encoder emits, without reading a blob byte", async () => {
  const bytes = await encodeBundle(read, blobBytes, [root.id])
  const measured = measureBundle(read, [root.id])
  assert.equal(measured.bytes, bytes.byteLength) // one plan — the gauge and the download cannot disagree
  assert.equal(measured.blocks, 4)
  assert.equal(measured.blobs, 2) // distinct blobs, not descriptors
  // the gauge is cheap by construction: a closure whose blob bytes are
  // absent still measures, while the encoder faults on the same store
  assert.deepEqual(measureBundle(read, [root.id]), measured)
  await assert.rejects(
    () => encodeBundle(read, async () => undefined, [root.id]),
    (e: unknown) => isFault(e) && e.fault.code === "blob_bytes_missing",
  )
  // the measure walks the same closure law: an unknown root is no
  // smaller measure, and an empty root list carries nothing
  assert.throws(
    () => measureBundle(() => undefined, [root.id]),
    (e: unknown) => isFault(e) && e.fault.code === "block_unknown",
  )
  assert.throws(
    () => measureBundle(read, []),
    (e: unknown) => isFault(e) && e.fault.code === "bundle_empty",
  )
})

test("§5.6 a bundle exists to carry a closure: empty is refused on both sides", async () => {
  await assert.rejects(
    () => encodeBundle(read, blobBytes, []),
    (e: unknown) => isFault(e) && e.fault.code === "bundle_empty",
  )
  assert.throws(
    () => decodeBundle(utf8.encode("\n")),
    (e: unknown) => isFault(e) && e.fault.code === "bundle_empty",
  )
  await assert.rejects(
    () => encodeBundle(read, async () => undefined, [root.id]),
    (e: unknown) => isFault(e) && e.fault.code === "blob_bytes_missing",
  )
})
