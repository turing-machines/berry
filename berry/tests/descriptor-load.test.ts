import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { compileSource } from "../compiler/compile.ts"
import { link } from "../compiler/link.ts"
import { parseSourceBlock } from "../compiler/source-format.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { contextDescriptorData, readContextDescriptor, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { encodeUtf8 } from "../utils/utf8.ts"
import type { Json } from "../utils/json.ts"

const text = (context: Context) => context.messages.flatMap(message => message.content.flatMap(part => part.kind === "text" ? [part.text] : [])).join("\n")
const names = (context: Context) => context.tools.map(tool => tool.name)
const probe: Tool = { definition: { name: "probe", description: "Observe the host", parameters: { type: "object" } }, execute: async memory => appendValue(memory, { observed: true }) }

const fixture = (resultBytes = 16_384) => {
  const memory = volatileMemory()
  const source = new Map(parseSourceBlock(`---
model:
  class: generation
name: main
description: The caller
---
Read when needed: [[ module ]]
---
model:
  class: generation
name: module
description: A useful interface
tools: [probe, worker]
---
Module instructions. Nested reading: [[nested]]
---
model:
  class: generation
name: nested
description: Read separately
tools: [deeper]
---
Nested instructions.
---
model:
  class: generation
name: deeper
description: A nested computation
---
Deeper work.
---
model:
  class: generation
name: worker
description: A focused computation
---
Worker instructions.
`, "fixture").map(definition => [definition.name, definition]))
  const root = link(memory, compileSource(source, "main", new Map([["probe", probe.definition]])))
  const module = memory.get(readContextDescriptor(memory, root).system)!.edges[0]!
  const nested = memory.get(readContextDescriptor(memory, module).system)!.edges[0]!
  const processor = new Processor(memory, { resultBytes, tools: [probe] })
  const origin = processor.origin(root, appendValue(memory, {}))
  const invoke = async (head: Address, name: string, args: Record<string, Json>) => {
    const requested = processor.step(processor.state(head), ScriptedModel.call(name, args))
    const tool = processor.state(requested).tools[0]!
    assert.ok(tool, `expected a connected invocation of ${name}`)
    return processor.result(requested, tool.request, tool.slot, await tool.execute(memory, tool))
  }
  return { memory, processor, root, module, nested, origin, invoke, resultBytes }
}

test("descriptor load stays in its frame and exposes only its direct interface", async () => {
  const { memory, root, processor, module, nested, origin, invoke } = fixture()
  assert.ok(!names(processor.compile(origin)).includes("probe"))
  assert.match(processor.compile(origin).system, /module — A useful interface \(load: sha256:/)
  const listed = /\(load: (sha256:[0-9a-f]+)\)/.exec(processor.compile(origin).system)?.[1]
  assert.equal(listed, `sha256:${String(module).slice(0, 12)}`)
  const source = memory.get(readContextDescriptor(memory, root).system)!
  assert.ok(new TextDecoder().decode(source.data()).includes(reference(module)), "the immutable system source retains the full reference")
  const loaded = await invoke(origin, "load", { from: listed! })
  const state = processor.state(loaded)
  assert.equal(state.children.length, 0)
  assert.equal(state.registers.frame, undefined)
  assert.ok(state.registers.sessid.equals(processor.registers(origin).sessid))
  const context = processor.compile(loaded)
  assert.match(text(context), /Module instructions/)
  assert.ok(names(context).includes("probe"))
  assert.ok(names(context).includes("worker"))
  assert.ok(!names(context).includes("deeper"))
  assert.ok(context.addresses.includes(nested.toString()))
  const observed = await invoke(loaded, "probe", {})
  assert.match(text(processor.compile(observed)), /observed/)
  const deeper = await invoke(observed, "load", { from: reference(nested) })
  assert.ok(names(processor.compile(deeper)).includes("deeper"))
})

test("bindings replay from receipts, expire at base and return after another load", async () => {
  const { memory, processor, module, origin, invoke, resultBytes } = fixture()
  const loaded = await invoke(origin, "load", { from: reference(module) })
  const again = await invoke(loaded, "load", { from: reference(module) })
  assert.equal(names(processor.compile(again)).filter(name => name === "worker").length, 1)
  const restored = volatileMemory()
  const replay = importBundle(restored, exportBundle(memory, again))
  assert.deepEqual(new Processor(restored, { resultBytes, tools: [probe] }).compile(replay), processor.compile(again))
  const fresh = processor.input(again, [{ kind: "text", text: "Continue" }])
  const cut = processor.setBase(fresh, fresh)
  assert.ok(!names(processor.compile(cut)).includes("worker"))
  assert.ok(!names(processor.compile(cut)).includes("probe"))
  const reloaded = await invoke(cut, "load", { from: reference(module) })
  assert.ok(names(processor.compile(reloaded)).includes("worker"))
})

test("a child starts with its own tools and a departing read does not cancel its invocation", async () => {
  const { processor, module, origin, invoke } = fixture()
  const loaded = await invoke(origin, "load", { from: reference(module) })
  const launched = processor.step(processor.state(loaded), ScriptedModel.call("worker", {}))
  const child = processor.state(launched).children[0]!
  assert.ok(child)
  assert.ok(!names(processor.compile(child.head)).includes("probe"))
  const inherited = processor.setBase(child.head, processor.registers(loaded).base)
  assert.match(text(processor.compile(inherited)), /Module instructions/)
  assert.ok(!names(processor.compile(inherited)).includes("probe"))
  const fresh = processor.input(launched, [{ kind: "text", text: "New window" }])
  const cut = processor.setBase(fresh, fresh)
  assert.ok(!names(processor.compile(cut)).includes("worker"))
  assert.equal(processor.state(cut).children.length, 1)
  const finished = processor.step(processor.state(child.head), ScriptedModel.say("Child finished"))
  const joined = processor.join(processor.select(cut, finished), finished)
  assert.match(text(processor.compile(joined)), /Child finished/)
})

test("byte windows, ordinary frontmatter and unshown interfaces do not offer tools", async () => {
  const { memory, processor, module, origin, invoke } = fixture()
  const bytes = await invoke(origin, "load", { from: reference(module), start_byte: 0, end_byte: 16 })
  assert.ok(!names(processor.compile(bytes)).includes("probe"))
  const raw = memory.append(encodeUtf8("---\nmodel:\n  class: generation\nname: fake\ntools: [probe]\n---\nJust text"), [])
  const input = processor.input(bytes, [{ kind: "data", address: raw, mediaType: "text/plain" }])
  const loaded = await invoke(input, "load", { from: reference(raw) })
  assert.ok(!names(processor.compile(loaded)).includes("probe"))
  const small = fixture(128)
  const limited = await small.invoke(small.origin, "load", { from: reference(small.module) })
  assert.match(text(small.processor.compile(limited)), /toolsShown.*false/)
  assert.ok(!names(small.processor.compile(limited)).includes("probe"))
})

const descriptor = (memory: Memory, name: string, body: string, tools: readonly Address[] = []) => {
  const system = memory.append(encodeUtf8(body), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: body, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("name collisions preserve exact targets and refuse ambiguous named dispatch", async () => {
  const { memory, processor, origin, invoke } = fixture()
  const connected = toolDefinitionAddress(memory, probe.definition)
  const other = descriptor(memory, "probe", "Different computation")
  const module = descriptor(memory, "ambiguous", "Two targets", [connected, other])
  const input = processor.input(origin, [{ kind: "data", address: module, mediaType: "application/octet-stream" }])
  const loaded = await invoke(input, "load", { from: reference(module) })
  const context = processor.compile(loaded)
  assert.ok(!names(context).includes("probe"))
  assert.match(text(context), /Conflicting tool names/)
  assert.ok(context.addresses.includes(other.toString()))
  assert.ok(context.addresses.includes(connected.toString()))
  const rejected = processor.step(processor.state(loaded), ScriptedModel.call("probe", {}))
  assert.equal(processor.state(rejected).tools.length, 0)
  assert.equal(processor.state(rejected).children.length, 0)
  const requested = processor.step(processor.state(loaded), ScriptedModel.call("call", { tool: reference(other), argument: {} }))
  assert.equal(processor.state(requested).children.length, 1)
})

test("large native schemas do not displace loaded instructions or repeat in receipts", async () => {
  const memory = volatileMemory()
  const tool: Tool = {
    definition: { name: "large_schema", description: "Native description", parameters: {
      type: "object", properties: { value: { type: "string", description: "Schema detail ".repeat(2000) } },
    } },
    execute: async held => appendValue(held, { observed: true }),
  }
  const target = toolDefinitionAddress(memory, tool.definition)
  const instructions = Array.from({ length: 85 }, (_, i) => `Instruction ${i + 1}: preserve source data and publish verified files.`).join("\n")
  const module = descriptor(memory, "instructions", instructions, [target])
  const root = descriptor(memory, "root", "Load the referenced instructions")
  const processor = new Processor(memory, { resultBytes: 16_384, tools: [tool] })
  const origin = processor.origin(root, appendValue(memory, { module: reference(module) }))
  const requested = processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(module) }))
  const pending = processor.state(requested).tools[0]!
  const loaded = processor.result(requested, pending.request, pending.slot, await pending.execute(memory, pending))
  const context = processor.compile(loaded)
  const receipt = JSON.parse(context.messages.at(-1)!.content.flatMap(part => part.kind === "text" ? [part.text] : []).join(""))
  assert.match(receipt.result.instructions.content, /Instruction 85:/)
  assert.doesNotMatch(receipt.result.instructions.content, /Partial view/)
  assert.deepEqual(receipt.result.tools, [{ address: `sha256:${String(target).slice(0, 12)}`, name: tool.definition.name }])
  assert.doesNotMatch(text(context), /Schema detail/)
  assert.deepEqual(context.tools.find(held => held.name === tool.definition.name)?.parameters, tool.definition.parameters)
  const replay = volatileMemory()
  const head = importBundle(replay, exportBundle(memory, loaded))
  assert.deepEqual(new Processor(replay, { resultBytes: 16_384, tools: [tool] }).compile(head), context)
})
