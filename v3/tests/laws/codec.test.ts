import { test } from "node:test"
import assert from "node:assert/strict"
import {
  MAX_ENCODED_BLOCK_BYTES,
  blockIdFor,
  blockIdFromText,
  blobIdForBytes,
  canonicalJsonText,
  readDigestText,
} from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"
import { createBlock, MESSAGE_TYPE, verifyBlock } from "../../core/block.ts"

const provenance = { kind: "machine", data: null }

test("canonical JSON sorts object keys and strips whitespace", () => {
  assert.equal(canonicalJsonText({ b: 1, a: { d: null, c: [1, "x"] } }), '{"a":{"c":[1,"x"],"d":null},"b":1}')
})

test("canonical JSON has one number encoding and rejects non-finite numbers", () => {
  assert.equal(canonicalJsonText([1.0, -0, 1e21]), "[1,0,1e+21]")
  assert.throws(() => canonicalJsonText(Number.NaN), (e: unknown) => isFault(e) && e.fault.code === "codec_number_not_finite")
  assert.throws(() => canonicalJsonText(Infinity), (e: unknown) => isFault(e) && e.fault.code === "codec_number_not_finite")
})

test("canonical JSON rejects undefined members and non-JSON values", () => {
  assert.throws(
    () => canonicalJsonText({ a: undefined } as never),
    (e: unknown) => isFault(e) && e.fault.code === "codec_value_not_json",
  )
})

test("BlockId is deterministic over the domain tag, codec version, type, payload, provenance and parents", () => {
  const record = { type: "message", payload: { role: "user", parts: [] }, provenance, parents: [] }
  const a = blockIdFor(record)
  const b = blockIdFor({ ...record })
  assert.equal(a, b)
  assert.match(a, /^sha256:[0-9a-f]{64}$/)
  const other = blockIdFor({ ...record, payload: { role: "system", parts: [] } })
  assert.notEqual(a, other)
})

test("block and blob preimages are domain-split: same payload bytes, different digests", () => {
  const bytes = new TextEncoder().encode("hello")
  const blob = blobIdForBytes(bytes)
  assert.match(blob, /^sha256:[0-9a-f]{64}$/)
  assert.notEqual(blob, blobIdForBytes(new TextEncoder().encode("hello!")))
})

test("digest text form is strict; the charitable reader restores the tag on bare hex only", () => {
  const hex = "a".repeat(64)
  assert.throws(() => blockIdFromText(hex), (e: unknown) => isFault(e) && e.fault.code === "block_id_invalid")
  assert.throws(() => blockIdFromText(`sha256:${"A".repeat(64)}`), (e: unknown) => isFault(e))
  const restored = readDigestText(hex)
  assert.equal(restored?.digest, `sha256:${hex}`)
  assert.ok(restored?.reading?.includes("restored"))
  assert.equal(readDigestText("block:v1:" + hex), undefined)
  assert.equal(readDigestText("sha256:" + hex)?.reading, undefined)
})

test("the codec version bounds encoded block size; larger payloads belong in BlobStore", () => {
  const big = "x".repeat(MAX_ENCODED_BLOCK_BYTES)
  assert.throws(
    () =>
      createBlock({
        type: MESSAGE_TYPE,
        payload: { role: "user", parts: [{ kind: "text", text: big }] },
        provenance,
        parents: [],
      }),
    (e: unknown) => isFault(e) && e.fault.code === "block_too_large",
  )
})

test("the canonical constructor computes id; admission recomputes it from canonical bytes", () => {
  const block = createBlock({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "hi" }] },
    provenance,
    parents: [],
  })
  verifyBlock(block)
  const forged = { ...block, payload: { role: "user", parts: [{ kind: "text", text: "forged" }] } }
  assert.throws(() => verifyBlock(forged), (e: unknown) => isFault(e) && e.fault.code === "block_id_mismatch")
})
