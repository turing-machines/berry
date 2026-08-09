import assert from "node:assert/strict"
import test from "node:test"
import { sayRuns } from "../../app/src/say-chips.ts"

/**
 * THE INLINE OFFER: a say:-schemed markdown link in the model's words is a
 * pressable chip at its own place in the text; everything else stays the
 * words it already was. The reader is total and charitable — the one law
 * this file pins, because a strict reader here would turn half-shaped
 * prose into dead chips or eaten text.
 */

test("an offer stands at its place among the words, and says its target", () => {
  const runs = sayRuns("Want one? I can make [🎨 a palette](say: make me a palette) — or tell me yours.")
  assert.deepEqual(runs, [
    { kind: "text", text: "Want one? I can make " },
    { kind: "chip", label: "🎨 a palette", say: "make me a palette" },
    { kind: "text", text: " — or tell me yours." },
  ])
})

test("an empty target says the label itself", () => {
  assert.deepEqual(sayRuns("[Yes](say:) or [No](say: )"), [
    { kind: "chip", label: "Yes", say: "Yes" },
    { kind: "text", text: " or " },
    { kind: "chip", label: "No", say: "No" },
  ])
})

test("plain words and ordinary links stay exactly what they were", () => {
  const plain = "Plain words with [an ordinary link](https://example.com) inside."
  assert.deepEqual(sayRuns(plain), [{ kind: "text", text: plain }])
  assert.deepEqual(sayRuns(""), [])
})

test("a half-shaped mark is words, never a dead chip", () => {
  const half = "An unclosed [offer](say: without its paren"
  assert.deepEqual(sayRuns(half), [{ kind: "text", text: half }])
})
