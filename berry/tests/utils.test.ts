import assert from "node:assert/strict"
import test from "node:test"
import { encodeBase64, decodeBase64 } from "../utils/base64.ts"
import { equalBytes } from "../utils/bytes.ts"
import { countValues } from "../utils/collections.ts"
import { decodeHex, encodeHex } from "../utils/hex.ts"
import { compareText, boundedEditDistance } from "../utils/text.ts"
import { decodeUtf8, encodeUtf8 } from "../utils/utf8.ts"
import { externalHttpUrl } from "../utils/url.cjs"
import { escapeHtml } from "../utils/html.ts"
import { dotProduct, normalizeVector } from "../utils/vector.ts"

test("shared binary codecs preserve every octet and respect subarray boundaries", () => {
  const backing = Uint8Array.from({ length: 65_540 }, (_, at) => at % 256)
  for (const bytes of [new Uint8Array(), backing.subarray(1, 2), backing.subarray(1, 257), backing.subarray(2, 65_538)]) {
    const reference = Buffer.from(bytes)
    assert.equal(encodeHex(bytes), reference.toString("hex"))
    assert.equal(encodeBase64(bytes), reference.toString("base64"))
    assert.ok(equalBytes(decodeHex(encodeHex(bytes)), bytes))
    assert.ok(equalBytes(decodeBase64(encodeBase64(bytes)), bytes))
  }
  for (const spelling of ["a", "AA=", "AB==", "AA==\n", "__8="]) assert.throws(() => decodeBase64(spelling), /canonical base64/)
  for (const spelling of ["a", "FF", "0g"]) assert.throws(() => decodeHex(spelling), /hexadecimal/)
  assert.equal(equalBytes(new Uint8Array([1]), new Uint8Array([1, 0])), false)
})

test("shared text and collection operations preserve their distinct contracts", () => {
  const text = "Память 🧠"
  assert.equal(decodeUtf8(encodeUtf8(text)), text)
  assert.throws(() => decodeUtf8(new Uint8Array([0xff])))
  assert.equal(decodeUtf8(new Uint8Array([0xff]), false), "�")
  assert.equal(compareText("a", "b"), -1)
  assert.equal(boundedEditDistance("abcd", "acd", 2), 1)
  assert.ok(boundedEditDistance("abcd", "xyz", 2) > 2)
  const counts = countValues(["__proto__", "b", "__proto__", "constructor"])
  assert.equal(counts["__proto__"], 2)
  assert.equal(counts["constructor"], 1)
  assert.equal(externalHttpUrl("https://example.test/a"), "https://example.test/a")
  for (const url of ["/relative", "berry://app/a", "javascript:alert(1)", "file:///tmp/a"]) assert.equal(externalHttpUrl(url), undefined)
  assert.equal(escapeHtml('<a title="x">&'), "&#60;a title=&#34;x&#34;&#62;&#38;")
  const vector = normalizeVector(new Float32Array([3, 4]))
  assert.ok(Math.abs(dotProduct(vector, vector) - 1) < 1e-6)
  assert.equal(dotProduct(normalizeVector(new Float32Array(2)), vector), 0)
  assert.throws(() => dotProduct(vector, new Float32Array(1)), /dimensions/)
})
