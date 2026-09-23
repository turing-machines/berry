import assert from "node:assert/strict"
import test from "node:test"
import { fitPassages } from "../composition/context-fit.ts"
import type { Passage } from "../composition/reflection-evidence.ts"

const passage = (n: number, role: string, size: number): Passage => ({ source: `sha256:${String(n).padStart(64, "0")}`, role, text: "x".repeat(size), complete: true, via: "glass", from: role })
const bytes = (held: readonly Passage[]) => held.reduce((sum, item) => sum + 96 + item.via.length + item.from.length + item.text.length, 0)

test("passages that fit go whole and unmarked", () => {
  const held = [passage(1, "person", 500), passage(2, "assistant", 500)]
  assert.equal(fitPassages(held, 10_000), held)
})

test("the assistant's words are shortened first, the longest first, and the person's words last", () => {
  const held = [passage(1, "person", 3000), passage(2, "assistant", 6000), passage(3, "assistant", 1000), passage(4, "heard", 2000)]
  const fitted = fitPassages(held, 9000)
  assert.ok(bytes(fitted) <= 9000)
  assert.equal(fitted.length, 4, "nothing is dropped")
  assert.equal(fitted[0]!.text.length, 3000, "the person's words stay whole")
  assert.equal(fitted[3]!.text.length, 2000, "heard voices stay whole while the assistant's can give")
  assert.ok(fitted[1]!.text.length < 6000 && fitted[1]!.complete === false)
  assert.equal(fitted[2]!.text.length, 1000, "a short response keeps its length while a longer one gives")
})

test("when even the least of every passage cannot fit, passages are thinned evenly, the person's last", () => {
  const held = Array.from({ length: 400 }, (_, n) => passage(n, n % 10 === 0 ? "person" : "heard", 400))
  const fitted = fitPassages(held, 40_000)
  assert.ok(bytes(fitted) <= 40_000)
  assert.equal(fitted.filter(item => item.role === "person").length, 40, "every word of the person survives")
  const kept = fitted.map(item => Number(item.source.slice(-4)))
  assert.deepEqual(kept, [...kept].sort((a, b) => a - b), "order is kept")
  const heard = kept.filter(n => n % 10 !== 0)
  assert.ok(heard[0]! < 40 && heard.at(-1)! > 360, "thinning spans the whole stretch")
})
