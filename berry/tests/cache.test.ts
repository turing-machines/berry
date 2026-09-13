import assert from "node:assert/strict"
import test from "node:test"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { isObservation } from "../processor/compile.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"

const options = { resultBytes: 4096 }
const descriptor = (memory: Memory, name: string): Address => {
  const system = memory.append(new TextEncoder().encode(name), [])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), edgeSet([system]))
}
const sample = (memory: Memory, admitted: number): Address => appendValue(memory, {
  run: { start: "run", modelSteps: { admitted, limit: 10, remaining: 10 - admitted, shared: true }, elapsedMilliseconds: admitted * 1000 },
  computation: { request: "r", modelSteps: { admitted } },
  currentGenerationIncluded: true,
  context: { projectionBytes: 1, limitBytes: 100, observationIncluded: false },
})
const body = (context: Context): Context => ({ ...context, messages: context.messages.filter((message) => !isObservation(message)) })

test("the prefix is stable: consecutive windows agree byte for byte up to the previous head, and only the observation riding the tail differs", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, { task: "count the words" }))
  const first = processor.observation(origin, sample(memory, 1))
  const one = processor.compile(first)
  assert.ok(isObservation(one.messages.at(-1)!), "the observation rides the tail")
  const stepped = processor.step(processor.state(first), ScriptedModel.call("store", { value: "work" }))
  const pending = processor.state(stepped)
  assert.equal(pending.status, "waiting")
  const landed = pending.status === "waiting" ? processor.result(stepped, pending.tools[0]!.request, pending.tools[0]!.slot, appendValue(memory, { ok: true })) : stepped
  const two = processor.compile(processor.observation(landed, sample(memory, 2)))
  assert.equal(two.system, one.system, "the system region is constant for the frame's life")
  assert.deepEqual(two.tools, one.tools)
  const held = responsesInput(body(one))
  const later = responsesInput(two)
  assert.deepEqual(later.slice(0, held.length), held, "on the wire, the earlier window minus its observation is a prefix of the later one")
  assert.equal(JSON.stringify(later.slice(0, held.length)), JSON.stringify(held), "byte for byte: the key order and the spellings are stable")
  assert.equal(later.length, held.length + 2, "what follows the prefix is the generation and receipt annotated with the new observation")
  assert.ok(later.slice(held.length).some((item) => JSON.stringify(item).includes("Machine observation")), "the new observation is at the tail")
})
