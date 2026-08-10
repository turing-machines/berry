import { test } from "node:test"
import assert from "node:assert/strict"
import { redactJson } from "../../ports/log.ts"
import { buildRedactor } from "../../composition/redactor.ts"

const utf8 = new TextEncoder()
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

const KEY = "8d0c60222647abfe1d1d5b3ce7c84cc5e6ee8a30"

test("§18.2 the redactor collects credential-shaped environment values and marks with name and count", () => {
  const redactor = buildRedactor({ SERPER_API_KEY: KEY, HOME: "/home/u", PATH: "/usr/bin" })
  assert.equal(redactor.empty, false)
  // the live tape's exact leak: `env` output crossing into the record
  assert.equal(redactor.text(`SERPER_API_KEY=${KEY}`), "SERPER_API_KEY=[SERPER_API_KEY: 40 chars redacted]")
  assert.equal(redactor.text("no secrets here"), "no secrets here")
  assert.equal(redactor.text("/home/u"), "/home/u") // non-credential names never join
})

test("§18.2 one value under several names marks with the shortest — the canonical one", () => {
  const redactor = buildRedactor({ RATCHET_SECRET_SERPER_API_KEY: KEY, SERPER_API_KEY: KEY })
  assert.equal(redactor.text(KEY), "[SERPER_API_KEY: 40 chars redacted]")
})

test("§18.2 byte-exact replacement: binary bytes never pass a lossy decode, text bytes scrub whole", () => {
  const redactor = buildRedactor({ API_TOKEN: "secret-value-123" })
  const scrubbed = redactor.bytes(utf8.encode(`header secret-value-123 trailer secret-value-123`))
  assert.equal(decode(scrubbed), "header [API_TOKEN: 16 chars redacted] trailer [API_TOKEN: 16 chars redacted]")
  const binary = new Uint8Array([0, 255, 1, 254, 2])
  assert.deepEqual(redactor.bytes(binary), binary) // untouched bytes come back identical
})

test("§18.2 a short value is noise, not a secret; an empty environment skips every walk", () => {
  const short = buildRedactor({ PIN_KEY: "1234" })
  assert.equal(short.text("1234"), "1234")
  const empty = buildRedactor({ HOME: "/home/u" })
  assert.equal(empty.empty, true)
})

test("§18.2 a value containing another scrubs whole — longer values first", () => {
  const redactor = buildRedactor({ SHORT_KEY: "abcdefgh", LONG_KEY: `xx-abcdefgh-yy` })
  assert.equal(redactor.text("xx-abcdefgh-yy"), "[LONG_KEY: 14 chars redacted]")
})

test("§11.16 redactJson walks the structure: a numeric secret inside a JSON number becomes the mark, the value never reparses broken", () => {
  const redactor = buildRedactor({ NUMERIC_API_KEY: "271828182845" })
  const value = {
    exact: 271828182845, // the secret's digits as one JSON number
    embedded: 99271828182845, // and inside a longer one — the serialize-then-reparse SyntaxError case
    note: "key 271828182845 in text",
    clean: [7, "plain"],
  }
  const scrubbed = redactJson(redactor, value)
  assert.equal(scrubbed.exact, "[NUMERIC_API_KEY: 12 chars redacted]") // the whole number replaced by the mark
  assert.equal(scrubbed.embedded, "99[NUMERIC_API_KEY: 12 chars redacted]")
  assert.equal(scrubbed.note, "key [NUMERIC_API_KEY: 12 chars redacted] in text") // a string-embedded secret scrubs as before
  assert.deepEqual(scrubbed.clean, [7, "plain"]) // structure preserved around the marks
  // an untouched value keeps its composed identity — no walk invents a copy
  const clear = { amount: 42, note: "nothing secret" }
  assert.equal(redactJson(redactor, clear), clear)
})

test("§18.2/§11.16 a value with JSON-escaped characters scrubs inside JSON text — the doors carry JSON, not raw bytes", () => {
  const secret = 'quo"te\\back\nline0123456789'
  const redactor = buildRedactor({ AWKWARD_API_KEY: secret })
  // the provider door: the composed context leaves as one JSON text
  const context = JSON.stringify({ window: [`the model printed ${secret} here`] })
  const scrubbed = redactor.text(context)
  assert.ok(!scrubbed.includes(JSON.stringify(secret).slice(1, -1)))
  assert.ok(scrubbed.includes("[AWKWARD_API_KEY: 26 chars redacted]"))
  assert.deepEqual(JSON.parse(scrubbed), { window: ["the model printed [AWKWARD_API_KEY: 26 chars redacted] here"] }) // the text stays valid JSON
  // the raw form still scrubs where text is plain
  assert.equal(redactor.text(secret), "[AWKWARD_API_KEY: 26 chars redacted]")
})
