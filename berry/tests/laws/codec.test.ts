import { test } from "node:test"
import assert from "node:assert/strict"
import { CODEC, blockIdFromText, readDigestText } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"

const provenance = { kind: "machine", data: null }

test("§2.3 canonical JSON: one object-key order, no whitespace", () => {
  assert.equal(CODEC.text({ b: 1, a: { d: null, c: [1, "x"] } }), '{"a":{"c":[1,"x"],"d":null},"b":1}')
})

test("§2.3 canonical JSON: one number encoding, finite numbers only", () => {
  assert.equal(CODEC.text([1.0, -0, 1e21]), "[1,0,1e+21]")
  assert.throws(() => CODEC.text(Number.NaN), (e: unknown) => isFault(e) && e.fault.code === "codec_number_not_finite")
  assert.throws(() => CODEC.text(Infinity), (e: unknown) => isFault(e) && e.fault.code === "codec_number_not_finite")
})

test("§2.3 canonical JSON rejects non-JSON members", () => {
  assert.throws(
    () => CODEC.text({ a: undefined } as never),
    (e: unknown) => isFault(e) && e.fault.code === "codec_value_not_json",
  )
})

test("§4.5 BlockId is deterministic over type, payload, provenance and ordered parents", () => {
  const preimage = { type: "message", payload: { role: "user", parts: [] }, provenance, parents: [] }
  const a = CODEC.blockId(preimage)
  const b = CODEC.blockId({ ...preimage })
  assert.equal(a, b)
  assert.match(a, /^sha256:[0-9a-f]{64}$/)
  assert.notEqual(a, CODEC.blockId({ ...preimage, payload: { role: "system", parts: [] } }))
  assert.notEqual(a, CODEC.blockId({ ...preimage, provenance: { kind: "model", data: null } }))
  assert.notEqual(a, CODEC.blockId({ ...preimage, type: "custom" }))
})

test("§2.1 domain tags live in the hashed preimage: block and blob digests never collide", () => {
  const payload = "hello"
  const blockId = CODEC.blockId({ type: "blob", payload, provenance, parents: [] })
  const blobId = CODEC.blobId(new TextEncoder().encode(payload))
  assert.notEqual(blockId as string, blobId as string)
  assert.notEqual(blobId, CODEC.blobId(new TextEncoder().encode("hello!")))
})

test("§2.1/§4.5 golden pin: the exact preimage recipe — domain tag, codec version, key order — is frozen", () => {
  const id = CODEC.blockId({ type: "message", payload: { role: "user", parts: [] }, provenance, parents: [] })
  assert.equal(id, "sha256:8afa1a53ed5d0366510a858b1c68cfd8f1d4d2ea7493332a4d70d085d1eba89b")
  const blob = CODEC.blobId(new TextEncoder().encode("hello"))
  assert.equal(blob, "sha256:821cd4d75a93fc1ce776b82b5f2e20e4b198bfe325c4e6a6b2ecee10bd945351")
})

test("§2.2 parsing validates the digest encoding strictly", () => {
  const hex = "a".repeat(64)
  assert.equal(blockIdFromText(`sha256:${hex}`), `sha256:${hex}`)
  for (const bad of [hex, `sha256:${hex.toUpperCase()}`, `sha256:${hex.slice(1)}`, `md5:${hex}`, ""]) {
    assert.throws(() => blockIdFromText(bad), (e: unknown) => isFault(e) && e.fault.code === "block_id_invalid")
  }
})

test("§17 Priors 2: a bare 64-hex digest restores its sha256: tag; nothing else lifts", () => {
  const hex = "b".repeat(64)
  assert.deepEqual(readDigestText(hex), { text: `sha256:${hex}`, restored: true })
  assert.deepEqual(readDigestText(`sha256:${hex}`), { text: `sha256:${hex}`, restored: false })
  assert.equal(readDigestText(hex.toUpperCase()), undefined)
  assert.equal(readDigestText("not a digest"), undefined)
})
