import { test } from "node:test"
import assert from "node:assert/strict"
import { CarryAssembler } from "../../adapters/llm/wire-carry.ts"

/**
 * The carry keeps the provider's own structure. The wire contract for
 * interleaved models: the sequence of reasoning blocks handed back must
 * match what the model produced — fragments of one block reassemble,
 * distinct blocks stay distinct, nothing is rearranged.
 */
test("fragments of one block concatenate; distinct blocks stay distinct, in order", () => {
  const carry = new CarryAssembler()
  carry.push({ reasoning_details: [{ type: "reasoning.text", text: "first the ", index: 0 }] })
  carry.push({ reasoning_details: [{ type: "reasoning.text", text: "plan", index: 0 }] })
  carry.push({ reasoning_details: [{ type: "reasoning.text", text: "then the act", index: 1 }] })
  assert.deepEqual(carry.value(), {
    reasoning_details: [
      { type: "reasoning.text", text: "first the plan", index: 0 },
      { type: "reasoning.text", text: "then the act", index: 1 },
    ],
  })
})

test("a later fragment completes its block and never overwrites it", () => {
  // The live shape: a signature arrives on the last delta of a block.
  const carry = new CarryAssembler()
  carry.push({ reasoning_details: [{ type: "reasoning.text", text: "so", format: "provider-v1" }] })
  carry.push({ reasoning_details: [{ type: "reasoning.text", text: "on", signature: "sig==" }] })
  assert.deepEqual(carry.value(), {
    reasoning_details: [{ type: "reasoning.text", text: "soon", format: "provider-v1", signature: "sig==" }],
  })
})

test("plain-text spellings fall back to the string form the contract admits", () => {
  const carry = new CarryAssembler()
  carry.push({ reasoning: "weighing " })
  carry.push({ reasoning_content: "it" })
  assert.deepEqual(carry.value(), { reasoning: "weighing it" })
})

test("structured details win over plain text, and a pass that never reasoned carries nothing", () => {
  const structured = new CarryAssembler()
  structured.push({ reasoning: "shadow" })
  structured.push({ reasoning_details: [{ type: "reasoning.text", text: "the real one" }] })
  assert.deepEqual(structured.value(), { reasoning_details: [{ type: "reasoning.text", text: "the real one" }] })

  const silent = new CarryAssembler()
  silent.push({ content: "just words" })
  assert.equal(silent.value(), undefined)
})
