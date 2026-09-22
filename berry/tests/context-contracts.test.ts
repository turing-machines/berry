import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { importBundle, exportBundle } from "../memory/bundle.ts"
import { readContextDescriptor, contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { edgeSet } from "../memory/block.ts"
import { Processor } from "../processor/processor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendEvent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { schemaDefinition, validateSchema } from "../utils/schema.ts"
import { contextInstructions } from "../model.ts"

test("past call identity does not require executable code; unavailable targets cannot be invoked", () => {
  const memory = volatileMemory()
  const body = memory.append(new TextEncoder().encode("Continue"), [])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [body])
  const processor = new Processor(memory, { resultBytes: 10000 })
  const argument = appendValue(memory, {})
  const origin = processor.origin(root, argument)
  const unavailable = memory.append(Uint8Array.from([255, 0, 1]), [body])
  const request = appendEvent(memory, { kind: "output", predecessor: origin, source: "machine", items: [{ kind: "invoke", tool: unavailable, argument }] })
  const head = appendEvent(memory, { kind: "result", predecessor: request, request, slot: 0, value: appendValue(memory, { done: true }) })
  const compiled = processor.compile(head)
  assert.ok(JSON.stringify(compiled.messages).includes(`sha256:${unavailable.toString().slice(0, 12)}`))
  assert.ok(compiled.addresses.includes(unavailable.toString()))
  assert.ok(!compiled.tools.some(tool => tool.address === reference(unavailable)))
  assert.throws(() => processor.invoke(head, unavailable, argument), /invalid context descriptor/)
})

test("descriptor contracts reject missing arguments and malformed returns; Memory policy covers raw calls and loaded interfaces", async () => {
  const source = readSource(new URL("../seed", import.meta.url).pathname)
  const memory = volatileMemory()
  const review = importBundle(memory, compileSeed(source, "acceptance", seedOffer(source)))
  const effect = { definition: { name: "effect", description: "effect", parameters: { type: "object" } }, execute: async () => { throw new Error("must never execute") } }
  const address = toolDefinitionAddress(memory, effect.definition)
  const text = memory.append(new TextEncoder().encode("root"), [])
  const edges = edgeSet([text, review])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(text))), edges)
  const processor = new Processor(memory, { resultBytes: 10000, tools: [effect] })
  const head = processor.origin(root, appendValue(memory, {}))
  const free = processor.step(processor.state(head), ScriptedModel.say("An ordinary free-form answer."))
  assert.equal(readEvent(memory, free).kind, "return", "returns is optional; no schema means no JSON requirement")
  for (const generation of [ScriptedModel.call("acceptance", {}), ScriptedModel.call("call", { tool: reference(review), argument: {} })]) {
    const rejected = processor.step(processor.state(head), generation)
    assert.equal(readEvent(memory, rejected).kind, "rejection")
    assert.equal(processor.state(rejected).children.length, 0)
  }
  const own = processor.origin(review, appendValue(memory, { task: reference(address) }))
  const raw = processor.step(processor.state(own), ScriptedModel.call("call", { tool: reference(address), argument: {} }))
  assert.equal(readEvent(memory, raw).kind, "rejection")
  assert.equal(processor.state(raw).tools.length, 0)
  const malformed = processor.step(processor.state(own), ScriptedModel.say("not JSON"))
  assert.equal(readEvent(memory, malformed).kind, "rejection")
  const valid = processor.step(processor.state(own), ScriptedModel.say(JSON.stringify({ task: reference(address), criteria: [], next_check: null })))
  assert.equal(readEvent(memory, valid).kind, "return")
  const cold = volatileMemory()
  const restored = importBundle(cold, exportBundle(memory, valid))
  assert.equal(new Processor(cold, { resultBytes: 10000, tools: [effect] }).status(restored), "terminal")
  assert.equal(readContextDescriptor(cold, review).effects, "memory")
})

test("named and addressed routines validate identical input; schema defaults are annotations", () => {
  const memory = volatileMemory()
  const body = memory.append(new TextEncoder().encode("Return the input"), [])
  const parameters = { type: "object", required: ["value"], additionalProperties: false, properties: { value: { type: "integer", default: 3 } } }
  const child = memory.append(contextDescriptorData({ name: "child", description: "child", parameters }, 0), [body])
  const edges = edgeSet([body, child])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(body))), edges)
  const processor = new Processor(memory, { resultBytes: 10000 })
  const head = processor.origin(root, appendValue(memory, {}))
  for (const args of [{}, { wrapper: { value: 3 } }]) {
    for (const generation of [ScriptedModel.call("child", args), ScriptedModel.call("call", { tool: reference(child), argument: args })]) {
      const refused = processor.step(processor.state(head), generation)
      assert.equal(readEvent(memory, refused).kind, "rejection")
      assert.equal(processor.state(refused).children.length, 0)
    }
  }
  for (const generation of [ScriptedModel.call("child", { value: 3 }), ScriptedModel.call("call", { tool: reference(child), argument: { value: 3 } })]) {
    const called = processor.step(processor.state(head), generation)
    assert.equal(processor.state(called).children.length, 1)
  }
})

test("a reducer forbids calls even after context replacement and cold reconstruction", () => {
  const memory = volatileMemory()
  const body = memory.append(Buffer.from("Return the supplied value without calling tools"), [])
  const root = memory.append(contextDescriptorData({ name: "reducer", description: "Reducer", parameters: { type: "object" }, effects: "none", returns: { type: "object" } }, 0), [body])
  const ordinary = memory.append(contextDescriptorData({ name: "ordinary", description: "Ordinary routine", parameters: { type: "object" } }, 0), [body])
  const processor = new Processor(memory, { resultBytes: 10000 })
  const argument = appendValue(memory, { value: 42 })
  const origin = processor.origin(root, argument)
  const shown = processor.compile(origin)
  assert.equal(shown.tools.length, 0)
  assert.equal(shown.argument?.message, true)
  assert.equal(shown.messages[0]?.address, reference(argument))
  assert.equal(shown.messages[0]?.content[0]?.kind === "text" && shown.messages[0].content[0].text, '{"value":42}')
  assert.ok(!contextInstructions(shown).includes('{"value":42}'), "the operand is rendered once, in its native user message")
  const extra = processor.input(origin, [{ kind: "text", text: "Keep the supplied value" }])
  const moved = processor.setBase(extra, extra)
  assert.equal(processor.compile(moved).messages.filter(message => message.address === reference(argument)).length, 1, "moving the window cannot drop or duplicate the reducer's operand")
  const replaced = processor.context(origin, ordinary)
  for (const head of [origin, replaced]) {
    assert.equal(processor.compile(head).toolChoice, "none")
    for (const call of [ScriptedModel.call("load", { from: reference(argument) }), ScriptedModel.call("store", { value: "unnecessary work" }), ScriptedModel.call("call", { tool: reference(ordinary), argument: {} })]) {
      const rejected = processor.step(processor.state(head), call)
      const event = readEvent(memory, rejected)
      assert.ok(event.kind === "rejection" && event.reason.includes("permits no tool calls"))
      assert.equal(processor.state(rejected).children.length, 0)
      assert.equal(processor.state(rejected).tools.length, 0)
    }
  }
  const cold = volatileMemory(), restored = importBundle(cold, exportBundle(memory, replaced))
  const replay = new Processor(cold, { resultBytes: 10000 })
  assert.equal(replay.compile(restored).toolChoice, "none")
  const returned = replay.step(replay.state(restored), ScriptedModel.say('{"value":42}'))
  assert.equal(readEvent(cold, returned).kind, "return")
})

test("independent routines preserve their input contract when exposed through the launch tool binding", () => {
  const memory = volatileMemory()
  const body = memory.append(Buffer.from("Return the input"), [])
  const parameters = { type: "object", required: ["value"], additionalProperties: false, properties: { value: { type: "integer", default: 3 } } }
  const child = memory.append(contextDescriptorData({ name: "child", description: "child", parameters, session: true }, 0), [body])
  const edges = edgeSet([body, child])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(body))), edges)
  const processor = new Processor(memory, { resultBytes: 10000, launch: async () => { throw new Error("this test only admits calls") } })
  const head = processor.origin(root, appendValue(memory, {}))
  for (const args of [{}, { wrapper: { value: 3 } }]) {
    for (const generation of [ScriptedModel.call("child", args), ScriptedModel.call("call", { tool: reference(child), argument: args })]) {
      const refused = processor.step(processor.state(head), generation)
      assert.equal(readEvent(memory, refused).kind, "rejection")
      assert.equal(processor.state(refused).tools.length, 0)
    }
  }
  for (const generation of [ScriptedModel.call("child", { value: 3 }), ScriptedModel.call("call", { tool: reference(child), argument: { value: 3 } })]) {
    assert.equal(processor.state(processor.step(processor.state(head), generation)).tools.length, 1)
  }
})

test("a waiting descriptor suspends its caller until a result; operator input interrupts the wait", () => {
  const memory = volatileMemory()
  const body = memory.append(new TextEncoder().encode("answer"), [])
  const child = memory.append(contextDescriptorData({ name: "child", description: "child", parameters: { type: "object" }, wait: true }, 0), [body])
  const edges = edgeSet([body, child])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(body))), edges)
  const processor = new Processor(memory, { resultBytes: 10000 })
  const head = processor.origin(root, appendValue(memory, {}))
  const called = processor.step(processor.state(head), ScriptedModel.call("child", {}))
  assert.equal(processor.status(called), "waiting")
  assert.equal(processor.status(processor.input(called, [{ kind: "text", text: "new work" }])), "ready")
  const frame = processor.state(called).children[0]!.head
  const done = processor.step(processor.state(frame), ScriptedModel.say("done"))
  const joined = processor.join(processor.select(called, done), done)
  assert.equal(processor.status(joined), "ready")
})

test("argument previews are automatic, bounded and replayable; structured callers can wait for children", () => {
  const memory = volatileMemory()
  const body = memory.append(new TextEncoder().encode("answer"), [])
  const evidence = memory.append(new TextEncoder().encode("Exact selected evidence. " + "界".repeat(10000)), [])
  const worker = memory.append(contextDescriptorData({ name: "worker", description: "worker", parameters: { type: "object" } }, 0), [body])
  const edges = edgeSet([body, worker])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" }, returns: { type: "object" } }, edges.findIndex(edge => edge.equals(body))), edges)
  const processor = new Processor(memory, { resultBytes: 10000 })
  const origin = processor.origin(root, appendValue(memory, { evidence: reference(evidence) }))
  const launched = processor.step(processor.state(origin), ScriptedModel.call("worker", { evidence: reference(evidence) }))
  const child = processor.state(launched).children[0]!.head
  const context = processor.compile(child)
  const shown = context.messages.flatMap(message => message.content.flatMap(part => part.kind === "text" && part.text.startsWith("Selected argument evidence") ? [part.text] : []))
  assert.match(shown.join(""), /Exact selected evidence/)
  assert.ok(Buffer.byteLength(shown.join("")) <= 4096)
  const cold = volatileMemory()
  const copied = importBundle(cold, exportBundle(memory, child))
  assert.deepEqual(new Processor(cold, { resultBytes: 10000 }).compile(copied), context)
  const waiting = processor.step(processor.state(launched), { items: [], finishReason: "stop" })
  assert.equal(processor.status(waiting), "waiting", "an empty wait is not a malformed final report")
})

test("contracts refuse unsupported constraints and never coerce evidence or accept malformed nested reports", () => {
  assert.throws(() => schemaDefinition({ type: "object", required: ["x", "x"] }), /unique/)
  assert.throws(() => schemaDefinition({ type: "string", format: "invented" }), /unsupported/)
  const schema = { type: "object", additionalProperties: false, required: ["rows"], properties: { rows: { type: "array", minItems: 1, items: { type: "integer", minimum: 0 } } } }
  schemaDefinition(schema)
  assert.throws(() => validateSchema({ rows: ["1"] }, schema), /integer/)
  assert.throws(() => validateSchema({ rows: [1], extra: true }, schema), /extra is not a field here; the fields are rows/)
  assert.throws(() => validateSchema({ rows: [-1] }, schema), /minimum/)
  validateSchema({ rows: [0, 1] }, schema)
})
