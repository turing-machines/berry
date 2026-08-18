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

test("§2.3 canonical key order is Unicode code-point order — an astral key sorts above U+E000, where UTF-16 units disagree", () => {
  // "\u{10000}" encodes as surrogates D800 DC00: UTF-16 code-unit order
  // would sort it BELOW "\uE000" though its code point is higher. The
  // codec must put the U+E000 key first — equivalently UTF-8 byte order.
  const astral = "\u{10000}"
  const privateUse = "\uE000"
  const text = CODEC.text({ [astral]: 1, [privateUse]: 2 })
  assert.equal(text, `{${JSON.stringify(privateUse)}:2,${JSON.stringify(astral)}:1}`)
  assert.ok(text.indexOf(JSON.stringify(privateUse)) < text.indexOf(JSON.stringify(astral)))
})

test("§2.3 one object-key order: shuffled key insertion orders produce identical canonical text", () => {
  // deterministic PRNG so the witness replays byte-identically
  let seed = 0x2f6e2b1
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  const keyPool = ["a", "b", "zz", "0", "_", "é", "\uE000", "\uFFFD", "\u{10000}", "\u{1F600}", "k.1", "k/2"]
  const randomValue = (depth: number): unknown => {
    const pick = rand()
    if (depth > 2 || pick < 0.3) return Math.floor(rand() * 1000)
    if (pick < 0.5) return keyPool[Math.floor(rand() * keyPool.length)]
    if (pick < 0.7) return [randomValue(depth + 1), randomValue(depth + 1)]
    const object: { [key: string]: unknown } = {}
    for (const key of keyPool) {
      if (rand() < 0.5) object[key] = randomValue(depth + 1)
    }
    return object
  }
  const shuffled = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(shuffled)
    if (typeof value !== "object" || value === null) return value
    const entries = Object.entries(value as { [key: string]: unknown })
    for (let i = entries.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1))
      const a = entries[i] as [string, unknown]
      entries[i] = entries[j] as [string, unknown]
      entries[j] = a
    }
    const out: { [key: string]: unknown } = {}
    for (const [key, member] of entries) out[key] = shuffled(member)
    return out
  }
  for (let round = 0; round < 50; round += 1) {
    const value = randomValue(0)
    assert.equal(CODEC.text(shuffled(value) as never), CODEC.text(value as never))
  }
})

test("§2.3 the codec version bounds the maximum nesting depth: past it the encoding faults, never overflows", () => {
  let nested: unknown = 0
  for (let i = 0; i < 130; i += 1) nested = [nested]
  assert.throws(
    () => CODEC.text(nested as never),
    (e: unknown) => isFault(e) && e.fault.code === "codec_depth_exceeded",
  )
})

test("§17 Priors 2: a bare 64-hex digest restores its sha256: tag; nothing else lifts", () => {
  const hex = "b".repeat(64)
  assert.deepEqual(readDigestText(hex), { text: `sha256:${hex}`, restored: true })
  assert.deepEqual(readDigestText(`sha256:${hex}`), { text: `sha256:${hex}`, restored: false })
  assert.equal(readDigestText(hex.toUpperCase()), undefined)
  assert.equal(readDigestText("not a digest"), undefined)
})

test("§2.5 a right-count digest in the wrong case restores to the address — never minted as words", () => {
  const hex = "a1b2".repeat(16)
  const upper = readDigestText(`sha256:${hex.toUpperCase()}`)
  assert.deepEqual(upper, { text: `sha256:${hex}`, restored: true })
  const mixed = readDigestText(`sha256:${"Ab".repeat(32)}`)
  assert.deepEqual(mixed, { text: `sha256:${"ab".repeat(32)}`, restored: true })
  // the exact shape alone restores: a wrong count stays absent (the
  // admission's malformed detector owns that teaching), prose stays prose
  assert.equal(readDigestText(`sha256:${"A".repeat(63)}`), undefined)
  assert.equal(readDigestText(`see sha256:${hex.toUpperCase()} above`), undefined)
})
