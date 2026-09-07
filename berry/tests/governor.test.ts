import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { spiralDepth, CALM_OUTPUT } from "../composition/governor.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"

const descriptor = (memory: Memory): ReturnType<Memory["append"]> => {
  const system = memory.append(new TextEncoder().encode("root"), [])
  return memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), edgeSet([system]))
}

test("the effort governor calms a run of generations that doubles with each spiral on the line, and nothing else", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory), appendValue(memory, {}))
  const sample = () => appendValue(memory, { sampled: true })
  const produce = (head: ReturnType<Processor["origin"]>) => processor.step(processor.state(head), ScriptedModel.call("call", { tool: "not-an-address", argument: {} }))
  assert.equal(spiralDepth(memory, processor.observation(origin, sample())), 0)
  const first = processor.step(processor.state(origin), { items: [], finishReason: "limit" })
  assert.equal(spiralDepth(memory, processor.observation(first, sample())), 1)
  assert.equal(spiralDepth(memory, produce(first)), 0, "one spiral calms one generation")
  const second = processor.step(processor.state(first), { items: [], finishReason: "limit" })
  assert.equal(spiralDepth(memory, processor.observation(second, sample())), 2)
  assert.equal(spiralDepth(memory, second), 2, "with or without the observation at the head")
  const third = processor.step(processor.state(second), { items: [], finishReason: "stop" })
  assert.equal(spiralDepth(memory, third), 3, "hidden reasoning that ended the generation empty is the same spiral")
  const acted = processor.step(processor.state(third), ScriptedModel.call("store", { value: 1 }))
  assert.equal(spiralDepth(memory, acted), 3, "after three spirals the calm holds past the first act")
  let head = third
  for (let produced = 1; produced <= 4; produced += 1) {
    head = produce(head)
    assert.equal(spiralDepth(memory, head), produced < 4 ? 3 : 0, `after three spirals the calm holds for four generations (${produced})`)
  }
  const other = processor.step(processor.state(origin), ScriptedModel.call("call", { tool: "not-an-address", argument: {} }))
  assert.equal(spiralDepth(memory, processor.observation(other, sample())), 0, "only the spiral calms the wire")
  assert.ok(CALM_OUTPUT >= 4096)
})
