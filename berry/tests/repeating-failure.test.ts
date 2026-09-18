import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import type { ToolDefinition } from "../model.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"

const BREAK: ToolDefinition = Object.freeze({ name: "break", description: "A tool that fails the same way every time.", parameters: { type: "object", properties: { attempt: { type: "number" } }, additionalProperties: false } })
const descriptor = (memory: Memory, name: string, tools: readonly Address[]) => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const fixture = (generate: () => Promise<ReturnType<typeof ScriptedModel.call>>) => {
  const memory = volatileMemory()
  const breaking: Tool = { definition: BREAK, execute: async () => { throw new Error("nothing here answers") } }
  const root = descriptor(memory, "root", [toolDefinitionAddress(memory, BREAK)])
  const trace: (MachineTrace | ProcessorTrace)[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, tools: [breaking], model: () => ({ generate }), observe: event => trace.push(event) })
  return { memory, root, machine, trace }
}

test("three identical failing calls in a row stop the computation until its next input: the machine ends the asking, not the budget", { timeout: 5000 }, async () => {
  let turns = 0
  const f = fixture(async () => { turns++; return ScriptedModel.call("break", {}) })
  await f.machine.start(exportBundle(f.memory, f.root), appendValue(f.memory, {}))
  const first = await f.machine.run(30)
  assert.equal(turns, 3, "the fourth asking is never admitted")
  assert.equal(first.steps, 3)
  assert.ok(f.trace.some(event => event.kind === "machine.exhausted" && event.reason === "repeating_failure"), "the run says why it ended")
  assert.notEqual(f.machine.status, "terminal", "the computation rests; it is not finished")
  // Words from the person wake it, and it may ask again: another three, no more.
  await f.machine.input([{ kind: "text", text: "Try once more" }])
  const second = await f.machine.run(30)
  assert.equal(turns, 6)
  assert.equal(second.steps, 3)
})

test("failing calls that differ are not a repetition: a changed argument or a changed answer keeps the computation stepping", { timeout: 5000 }, async () => {
  let turns = 0
  const f = fixture(async () => { turns++; return turns <= 6 ? ScriptedModel.call("break", { attempt: turns }) : ScriptedModel.say("Giving up") })
  await f.machine.start(exportBundle(f.memory, f.root), appendValue(f.memory, {}))
  const result = await f.machine.run(30)
  assert.equal(turns, 7, "six different askings and the words that end the frame")
  assert.equal(result.steps, 7)
  assert.ok(!f.trace.some(event => event.kind === "machine.exhausted"))
})
