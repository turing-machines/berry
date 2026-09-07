import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { effort } from "../composition/governor.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"

const descriptor = (memory: Memory): Address => {
  const system = memory.append(new TextEncoder().encode("root"), [])
  return memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), edgeSet([system]))
}

test("the effort governor calms only after a spiral, with hysteresis; the opening, trouble and routine run sharp and are only named", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory), appendValue(memory, {}))
  const sample = (): Address => appendValue(memory, { sampled: true })
  const act = (head: Address): Address => processor.step(processor.state(head), ScriptedModel.call("store", { value: 1 }))
  const landed = (head: Address, value: Address): Address => {
    const state = processor.state(head)
    assert.equal(state.status, "waiting")
    const pending = state.status === "waiting" ? state.tools[0] : undefined
    assert.ok(pending !== undefined)
    return processor.result(head, pending.request, pending.slot, value)
  }
  const at = (head: Address) => effort(memory, head)

  assert.deepEqual(at(processor.observation(origin, sample())), { tier: "sharp", reason: "opening", spirals: 0 }, "the opening shapes the plan")
  const acted = act(origin)
  assert.equal(at(acted).reason, "routine", "once the line has an output, a continuation is routine")
  const fine = landed(acted, appendValue(memory, { ok: true }))
  assert.deepEqual(at(processor.observation(fine, sample())), { tier: "sharp", reason: "routine", spirals: 0 }, "an act that landed is routine, and routine runs sharp: the model decides its own reasoning")
  const refused = landed(act(fine), appendValue(memory, { error: "refused" }))
  assert.deepEqual(at(refused), { tier: "sharp", reason: "trouble", spirals: 0 }, "a refused invocation since the last output is trouble")
  assert.equal(at(act(refused)).reason, "routine", "the next output closes the trouble")
  const malformed = processor.step(processor.state(fine), ScriptedModel.call("call", { tool: "not-an-address", argument: {} }))
  assert.deepEqual(at(malformed), { tier: "sharp", reason: "trouble", spirals: 0 }, "a rejected generation that carried something is trouble, not a spiral")

  const first = processor.step(processor.state(fine), { items: [], finishReason: "limit" })
  assert.deepEqual(at(processor.observation(first, sample())), { tier: "calm", reason: "spiral", spirals: 1 })
  assert.deepEqual(at(act(first)), { tier: "sharp", reason: "routine", spirals: 0 }, "one spiral calms one generation")
  const second = processor.step(processor.state(first), { items: [], finishReason: "limit" })
  assert.equal(at(processor.observation(second, sample())).spirals, 2)
  assert.equal(at(second).spirals, 2, "with or without the observation at the head")
  const third = processor.step(processor.state(second), { items: [], finishReason: "stop" })
  assert.equal(at(third).spirals, 3, "hidden reasoning that ended the generation empty is the same spiral")
  assert.deepEqual(at(landed(act(third), appendValue(memory, { error: "refused" }))), { tier: "calm", reason: "spiral", spirals: 3 }, "the calm after three spirals holds past the first act, trouble or not")
  let head = third
  for (let produced = 1; produced <= 4; produced += 1) {
    head = landed(act(head), appendValue(memory, { ok: true }))
    assert.equal(at(head).spirals, produced < 4 ? 3 : 0, `after three spirals the calm holds for four generations (${produced})`)
  }
  assert.equal(at(head).reason, "routine")
})
