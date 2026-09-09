import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { effort, pace } from "../composition/governor.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor, REASONING_WALL_REASON } from "../processor/processor.ts"

const descriptor = (memory: Memory): Address => {
  const system = memory.append(new TextEncoder().encode("root"), [])
  return memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), edgeSet([system]))
}

test("the effort governor reduces reasoning only after a spiral, calm until a receipt, with hysteresis; other work retains the model default", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory), appendValue(memory, {}))
  const sample = (): Address => appendValue(memory, { sampled: true })
  let acts = 0
  const act = (head: Address): Address => processor.step(processor.state(head), ScriptedModel.call("store", { value: acts += 1 }))
  const landed = (head: Address, value: Address): Address => {
    const state = processor.state(head)
    assert.equal(state.status, "waiting")
    const pending = state.status === "waiting" ? state.tools[0] : undefined
    assert.ok(pending !== undefined)
    return processor.result(head, pending.request, pending.slot, value)
  }
  const at = (head: Address) => effort(memory, head)

  assert.deepEqual(at(processor.observation(origin, sample())), { reason: "opening", spirals: 0 }, "the opening shapes the plan")
  const acted = act(origin)
  assert.equal(at(acted).reason, "routine", "once the line has an output, a continuation is routine")
  const fine = landed(acted, appendValue(memory, { ok: true }))
  assert.deepEqual(at(processor.observation(fine, sample())), { reason: "routine", spirals: 0 }, "routine work retains the configured model default")
  const refused = landed(act(fine), appendValue(memory, { error: "refused" }))
  assert.deepEqual(at(refused), { reason: "trouble", spirals: 0 }, "a refused invocation since the last output is trouble")
  assert.equal(at(act(refused)).reason, "routine", "the next output closes the trouble")
  const malformed = processor.step(processor.state(fine), ScriptedModel.call("call", { tool: "not-an-address", argument: {} }))
  assert.deepEqual(at(malformed), { reason: "trouble", spirals: 0 }, "a rejected generation that carried something is trouble, not a spiral")

  const first = processor.step(processor.state(fine), { items: [], finishReason: "limit" })
  assert.deepEqual(at(processor.observation(first, sample())), { reasoningEffort: "none", reason: "spiral", spirals: 1 })
  assert.deepEqual(at(act(first)), { reasoningEffort: "none", reason: "spiral", spirals: 1 }, "calm until a receipt: a call made is not yet an act observed")
  assert.deepEqual(at(landed(act(first), appendValue(memory, { ok: true }))), { reason: "routine", spirals: 0 }, "one spiral reduces effort until one receipt has landed")
  const cut = processor.step(processor.state(fine), { items: [{ kind: "text", text: "a long monologue" }], finishReason: "limit" })
  assert.deepEqual(at(processor.observation(cut, sample())), { reasoningEffort: "none", reason: "spiral", spirals: 1 }, "the cut words: words the output limit cut before any call are the same spiral")
  const second = processor.step(processor.state(first), { items: [], finishReason: "limit" })
  assert.equal(at(processor.observation(second, sample())).spirals, 2)
  assert.equal(at(second).spirals, 2, "with or without the observation at the head")
  const third = processor.step(processor.state(second), { items: [], finishReason: "stop" })
  assert.equal(at(third).spirals, 3, "hidden reasoning that ended the generation empty is the same spiral")
  assert.equal(at(processor.step(processor.state(third), { items: [], finishReason: "limit", limit: REASONING_WALL_REASON })).spirals, 4, "the wall's word: a generation the reasoning wall cut is the same spiral")
  assert.deepEqual(at(act(third)), { reasoningEffort: "none", reason: "spiral", spirals: 3 }, "reduced effort after three spirals holds until receipts land")
  let head = landed(act(third), appendValue(memory, { error: "refused" }))
  assert.equal(at(head).reason, "spiral", "after the third spiral the calm holds past the first receipt, refused or not")
  for (let produced = 2; produced <= 4; produced += 1) {
    head = landed(act(head), appendValue(memory, { ok: true }))
    assert.equal(at(head).spirals, produced < 4 ? 3 : 0, `the calm doubles to a ceiling of four receipts (${produced})`)
  }
  assert.equal(at(head).reason, "routine")
})

test("the gauge is read back: the median generation the observation states is the pace the wall stands above", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory), appendValue(memory, {}))
  assert.equal(pace(memory, origin), undefined, "no observation, no pace")
  const stated = processor.observation(origin, appendValue(memory, { run: { pace: { generations: 3, medianMs: 4200, longestMs: 9000 } } }))
  assert.equal(pace(memory, stated), 4200)
  const silent = processor.observation(origin, appendValue(memory, { run: {} }))
  assert.equal(pace(memory, silent), undefined, "an observation without a pace states none")
})
