import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { pace, walls } from "../composition/governor.ts"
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

test("the walls: hidden reasoning takes the share of what remains under the ceiling and never below the pace; the generation ends before the reserve", () => {
  const policy = { reasoningShare: 0.2, reasoningCeilingMs: 120_000, returnReserveMs: 15_000 }
  assert.deepEqual(walls(3_600_000, 4_000, policy), { reasoningWallMs: 120_000, generationWallMs: 3_581_000 }, "an hour's share would be twelve minutes: the ceiling binds")
  assert.deepEqual(walls(400_000, 4_000, policy), { reasoningWallMs: 80_000, generationWallMs: 381_000 }, "under the ceiling the share binds")
  assert.deepEqual(walls(100_000, 54_000, policy), { reasoningWallMs: 54_000, generationWallMs: 31_000 }, "the wall stands above the pace")
  assert.deepEqual(walls(10_000, 4_000, policy), { reasoningWallMs: 4_000, generationWallMs: 10_000 }, "within the reserve the last generation has the clock itself")
  assert.deepEqual(walls(0, 0, policy), { reasoningWallMs: 1, generationWallMs: 1 }, "never zero: a zero wall is no wall to the adapter")
})
