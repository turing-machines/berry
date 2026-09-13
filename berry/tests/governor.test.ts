import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { pace, walls, wallsInARow } from "../composition/governor.ts"
import { REASONING_WALL_REASON, REASONING_WALL_CAUSE, EMPTY_STOP_CAUSE } from "../model.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent, rejectionCause } from "../processor/record.ts"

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
  assert.deepEqual(walls(3_600_000, 4_000, 19_000, policy), { reasoningWallMs: 120_000, generationWallMs: 3_581_000 }, "an hour's share would be twelve minutes: the ceiling binds")
  assert.deepEqual(walls(400_000, 4_000, 19_000, policy), { reasoningWallMs: 80_000, generationWallMs: 381_000 }, "under the ceiling the share binds")
  assert.deepEqual(walls(100_000, 54_000, 69_000, policy), { reasoningWallMs: 54_000, generationWallMs: 31_000 }, "the wall stands above the pace")
  assert.deepEqual(walls(10_000, 4_000, 19_000, policy), { reasoningWallMs: 4_000, generationWallMs: 10_000 }, "within the reserve the last generation has the clock itself")
  assert.deepEqual(walls(0, 0, 15_000, policy), { reasoningWallMs: 1, generationWallMs: 1 }, "never zero: a zero wall is no wall to the adapter")
  assert.deepEqual(walls(3_600_000, 4_000, 19_000, policy, 1), { reasoningEffort: "low", reasoningWallMs: 60_000, generationWallMs: 3_581_000 }, "the wall after a wall stands at half the ceiling, and the generation is asked at low effort")
  assert.deepEqual(walls(3_600_000, 4_000, 19_000, policy, 2), { reasoningEffort: "none", reasoningWallMs: 60_000, generationWallMs: 3_581_000 }, "after two walls in a row the generation is asked at no reasoning effort")
  assert.deepEqual(walls(100_000, 54_000, 69_000, policy, 1), { reasoningEffort: "low", reasoningWallMs: 54_000, generationWallMs: 31_000 }, "and never below the pace")
})

test("the wall after a wall: the frame's last event being the wall's own rejection is what the governor reads", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory), appendValue(memory, {}))
  assert.equal(wallsInARow(memory, origin), 0)
  const walled = processor.step(processor.state(origin), { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, hidden: "the first half of a proof" })
  assert.equal(wallsInARow(memory, walled), 1, "a generation the wall cut is the wall's rejection")
  // The reasoning that streamed before the wall stands as data the rejection names, and the window says so.
  const rejection = readEvent(memory, walled)
  assert.ok(rejection.kind === "rejection" && rejection.value !== undefined, "the wall's rejection keeps the hidden reasoning")
  assert.equal(new TextDecoder().decode(memory.get(rejection.value!)!.data()), "the first half of a proof")
  const words = processor.compile(walled).messages.at(-1)!.content.map((part) => part.kind === "text" ? part.text : "").join("\n")
  assert.match(words, /The hidden reasoning of the rejected generation stands at sha256:[0-9a-f]{12} as data: load reads it, and the next generation continues from what it holds instead of reasoning it again\. The reasoning, whole, as it stood when the wall came:\nthe first half of a proof/, "the newest wall's reasoning rides whole with its source")
  // The machine publishes an observation before every generation: the check reads past it to the rejection.
  const observed = processor.observation(walled, appendValue(memory, { sample: 1 }))
  assert.equal(wallsInARow(memory, observed), 1, "the wall's rejection stands behind the observation the machine publishes before the next generation")
  const twice = processor.step(processor.state(observed), { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, hidden: "the second half" })
  assert.equal(wallsInARow(memory, processor.observation(twice, appendValue(memory, { sample: 3 }))), 2, "two walls in a row are counted through the observations between them")
  const both = processor.compile(twice).messages.filter((message) => "rejection" in message && message.rejection === true).map((message) => message.content.map((part) => part.kind === "text" ? part.text : "").join("\n"))
  assert.equal(both.length, 2)
  assert.match(both[0]!, /^generation rejected: .*\(its hidden reasoning stands at sha256:[0-9a-f]{12}\)$/, "the older wall steps back to one line: its reason and where its reasoning rests")
  assert.ok(!both[0]!.includes("the first half of a proof"), "the older chain no longer rides")
  assert.match(both[1]!, /The reasoning, whole, as it stood when the wall came:\nthe second half/, "the newest wall's reasoning rides whole: one chain in the window")
  const stopped = processor.step(processor.state(processor.observation(twice, appendValue(memory, { sample: 4 }))), { items: [], finishReason: "limit" })
  assert.equal(wallsInARow(memory, stopped), 3, "an empty stop after a wall is the wall's fact, nothing visible: the chain goes on")
  const spoken = processor.step(processor.state(observed), { items: [{ kind: "text", text: "words" }], finishReason: "stop" })
  assert.equal(wallsInARow(memory, spoken), 0, "a productive generation ends the spiral")
  const empty = processor.step(processor.state(origin), { items: [], finishReason: "limit" })
  assert.equal(wallsInARow(memory, empty), 1, "an empty stop is nothing visible, the wall's fact")
  const cut = processor.step(processor.state(origin), { items: [], finishReason: "limit", limit: "the output limit cut this generation" })
  assert.equal(wallsInARow(memory, cut), 0, "another rejection is not the wall's")
  // The cause rides as data: the record keeps the code beside the words, and a record written before the code is
  // read by the wall's words of its day, so a replay never depends on the spelling of the day.
  const wall = readEvent(memory, walled)
  assert.ok(wall.kind === "rejection" && wall.cause === REASONING_WALL_CAUSE, "the wall's rejection carries its cause")
  const stop = readEvent(memory, empty)
  assert.ok(stop.kind === "rejection" && stop.cause === EMPTY_STOP_CAUSE, "an empty stop carries its cause")
  assert.equal(rejectionCause({ kind: "rejection", predecessor: origin, reason: "hidden reasoning ran past the wall with nothing visible yet; reply with the next tool call" }), REASONING_WALL_CAUSE, "a record of the old spelling reads as the wall")
  assert.equal(rejectionCause({ kind: "rejection", predecessor: origin, reason: "the output limit cut this generation" }), undefined)
  // A refused generation's words ride whole in the newest rejection, as a wall's reasoning does.
  const refused = processor.step(processor.state(origin), { items: [{ kind: "text", text: "the design so far, see sha256:0123456789ab" }], finishReason: "stop" })
  const refusal = processor.compile(refused).messages.at(-1)!.content.map((part) => part.kind === "text" ? part.text : "").join("\n")
  assert.match(refusal, /The words of the rejected generation stand at sha256:[0-9a-f]{12} as data, not as a decision: load reads them\. The words, whole, as they were said:\nthe design so far, see sha256:0123456789ab/, "the refused words ride whole")
})
