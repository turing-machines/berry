import assert from "node:assert/strict"
import test from "node:test"
import { Address } from "../memory/address.ts"
import { addressLabel } from "../model.ts"
import { canonicalized, reference, resolveReference, spokenReferences } from "../processor/references.ts"
import { shortSpellings, shortened, SHORT_HEX } from "../utils/reference-text.ts"

const hex = (seed: string): string => (seed.repeat(64)).slice(0, 64)
/** a and b share their first twelve digits and part at the thirteenth; c stands alone. */
const a = "a1b2c3d4e5f6" + "0".repeat(52), b = "a1b2c3d4e5f6" + "1".repeat(52), c = hex("0123456789ab")
const visible = [a, b, c]

test("the window speaks short: a visible address is resolved whole, by a unique prefix of at least SHORT_HEX digits, and never by a guess", () => {
  assert.equal(resolveReference(visible, reference(Address.parse(c)))?.toString(), c, "whole and visible")
  assert.equal(resolveReference(visible, `sha256:${c.slice(0, SHORT_HEX)}`)?.toString(), c, "a unique short prefix")
  assert.equal(resolveReference(visible, `sha256:${c.slice(0, 20)}`)?.toString(), c, "any longer unique prefix")
  assert.equal(resolveReference(visible, `sha256:${a.slice(0, SHORT_HEX)}`), undefined, "a prefix two visible addresses share names neither")
  assert.equal(resolveReference(visible, `sha256:${a.slice(0, 13)}`)?.toString(), a, "one digit past the shared prefix names one")
  assert.equal(resolveReference(visible, `sha256:${b.slice(0, 13)}`)?.toString(), b)
  assert.equal(resolveReference(visible, `sha256:${c.slice(0, SHORT_HEX - 1)}`), undefined, "below SHORT_HEX nothing resolves")
  assert.equal(resolveReference(visible, reference(Address.parse(hex("ffff")))), undefined, "a whole address that is not visible resolves to nothing")
  assert.equal(resolveReference(visible, `sha256:${c.slice(0, 11)}x`), undefined, "a malformed spelling resolves to nothing")
})

test("the record keeps the whole address: spoken references are canonicalized where they resolve and left as words where they do not", () => {
  const short = `sha256:${c.slice(0, SHORT_HEX)}`
  assert.equal(canonicalized(visible, `see ${short} and ${short}.`), `see ${reference(Address.parse(c))} and ${reference(Address.parse(c))}.`)
  assert.equal(canonicalized(visible, `see sha256:${a.slice(0, SHORT_HEX)} (shared)`), `see sha256:${a.slice(0, SHORT_HEX)} (shared)`, "an ambiguous prefix stays as written")
  assert.deepEqual(spokenReferences(`x ${short} y sha256:${a} z sha256:abc`), [short, `sha256:${a}`], "spoken references are short or whole, standalone")
})

test("the window spells a visible address short only where its prefix is unique among the visible, and leaves every other address whole", () => {
  const spellings = shortSpellings(visible)
  assert.equal(spellings.get(c), `sha256:${c.slice(0, SHORT_HEX)}`)
  assert.equal(spellings.get(a), undefined, "a shared prefix keeps the whole spelling")
  assert.equal(spellings.get(b), undefined)
  const text = `receipt ${reference(Address.parse(c))} and ${reference(Address.parse(a))} and ${reference(Address.parse(hex("ffff")))}`
  assert.equal(shortened(spellings, text), `receipt sha256:${c.slice(0, SHORT_HEX)} and ${reference(Address.parse(a))} and ${reference(Address.parse(hex("ffff")))}`, "an address outside the visible set is never shortened")
})

test("source labels are usable local references and collisions retain full identity", () => {
  const local = `sha256:${c.slice(0, SHORT_HEX)}`
  assert.equal(addressLabel(`sha256:${c}`, visible), `[${local}]`)
  assert.equal(addressLabel(`sha256:${a}`, visible), `[sha256:${a}]`)
  assert.equal(resolveReference(visible, local)?.toString(), c)
  assert.equal(resolveReference(visible, `sha256:${a.slice(0, SHORT_HEX)}`), undefined)
  assert.equal(resolveReference(visible, `#${c}`), undefined)
  assert.equal(canonicalized(visible, `use ${local}`), `use sha256:${c}`)
  assert.deepEqual(spokenReferences(`[${local}]\ntext`), [local])
  assert.deepEqual(spokenReferences(`word${local} ${local}z`), [])
  assert.deepEqual(spokenReferences("#heading"), [], "ordinary hashtags are not memory references")
})
