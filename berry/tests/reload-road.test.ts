import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import type { Tool } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import type { Model } from "../model.ts"
import { encodeJson } from "../utils/json.ts"
import { encodeUtf8 } from "../utils/utf8.ts"

const descriptor = (memory: Memory, name: string, system: string, tools: readonly Address[] = [], systemEdges: readonly Address[] = []): Address => {
  const text = memory.append(encodeUtf8(system), systemEdges)
  const edges = edgeSet([text, ...tools])
  return memory.append(contextDescriptorData({ name, description: `${name} context`, parameters: { type: "object", additionalProperties: true } }, edges.findIndex(edge => edge.equals(text))), edges)
}
const words = (context: Parameters<Model["generate"]>[0]): string => context.messages.at(-1)?.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n") ?? ""

test("an unknown tool that a skill read below the base offered names the road back: the descriptor to load again", async () => {
  const memory = volatileMemory()
  const definition = { name: "probe", description: "a probe", parameters: { type: "object", additionalProperties: true } }
  const tool: Tool = { definition, execute: async (_standing, invocation) => invocation.argument }
  const skill = descriptor(memory, "skill", "SKILL", [toolDefinitionAddress(memory, definition)])
  const root = descriptor(memory, "root", `Read ${reference(skill)}`, [], [skill])
  const processor = new Processor(memory, { resultBytes: 1_000_000, tools: [tool] })
  const origin = processor.origin(root, memory.append(encodeJson({}), []))
  assert.ok(!processor.compile(origin).tools.some(held => held.name === "probe"))
  const loading = processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(skill) }))
  const load = processor.state(loading).tools[0]!
  const loaded = processor.result(loading, load.request, load.slot, await load.execute(memory, load))
  assert.ok(processor.compile(loaded).tools.some(held => held.name === "probe"), "the reading offers the skill's tool")
  const probing = processor.step(processor.state(loaded), ScriptedModel.call("probe", { x: 1 }))
  const probe = processor.state(probing).tools[0]!
  const probed = processor.result(probing, probe.request, probe.slot, await probe.execute(memory, probe))
  const folded = processor.setBase(probed, probing)
  assert.ok(!processor.compile(folded).tools.some(held => held.name === "probe"), "the reading stands below the base: its tools left the window")
  const rejected = processor.step(processor.state(folded), ScriptedModel.call("probe", { x: 2 }))
  const reason = words(processor.compile(rejected))
  assert.match(reason, /unknown tool: probe/)
  // The window spells the visible address short, as it spells every visible Block: the model copies what it sees.
  assert.ok(reason.includes(`probe is offered by skill, whose reading stands below the base, out of this window: load {"from":"${reference(skill).slice(0, 19)}`) && reason.includes(`"} offers it again`), reason)
  // A tool no reading of this frame ever offered names no road.
  const stranger = words(processor.compile(processor.step(processor.state(rejected), ScriptedModel.call("stranger", {}))))
  assert.match(stranger, /unknown tool: stranger/)
  assert.doesNotMatch(stranger, /offers it again/)
})
