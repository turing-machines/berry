import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { pace } from "../composition/governor.ts"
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
