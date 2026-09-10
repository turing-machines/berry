import assert from "node:assert/strict"
import test from "node:test"
import { addressFormats, gradeFormatProbe, prepareFormatProbe } from "../scripts/address-format-eval.ts"

test("format comparisons hold source bytes, roles, identity and order fixed", () => {
  const reference = prepareFormatProbe("sha-line", 32, "middle", 1)
  for (const format of addressFormats) {
    const probe = prepareFormatProbe(format, 32, "middle", 1)
    assert.deepEqual(probe.sources, reference.sources)
    assert.equal(probe.selected, reference.selected)
    assert.equal(probe.context.tools.length, 0)
    const question = probe.context.messages.at(-1)!.content[0]!
    assert.ok(question.kind === "text")
    assert.ok(!question.text.includes(probe.expected.source), "the forward lookup answer is not leaked by another question")
    assert.ok(!question.text.includes(probe.expected.assistant_source), "the role binding answer is never supplied in the question")
    assert.equal(gradeFormatProbe(probe, JSON.stringify(probe.expected)).allCorrect, true)
  }
})

test("the oracle separates attention, operand punctuation and metadata copying", () => {
  const probe = prepareFormatProbe("sha-line", 32, "end", 2)
  const bracketed = gradeFormatProbe(probe, JSON.stringify({ ...probe.expected, source: `[${probe.expected.source}]` }))
  assert.equal(bracketed.attention.sourceBinding, true)
  assert.equal(bracketed.operands.source, false)
  const confused = gradeFormatProbe(probe, JSON.stringify({ ...probe.expected, next_route: probe.expected.lookup_route }))
  assert.equal(confused.attention.boundary, false)
  assert.equal(confused.attention.reverseLookup, true)
  const echoed = gradeFormatProbe(probe, JSON.stringify({ ...probe.expected, copy: `[${probe.expected.source}]\n${probe.expected.copy}` }))
  assert.equal(echoed.copyExact, false)
  assert.equal(echoed.metadataEcho, true)
  assert.equal(Object.values(echoed.attention).every(Boolean), true)
  const empty = gradeFormatProbe(probe, "")
  assert.equal(Object.values(empty.attention).some(Boolean), false)
})
