import assert from "node:assert/strict"
import { pinnedArgument } from "../scripts/eval-value.ts"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import type { Context, Generation } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"

const options = { resultBytes: 4096 }
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const text = (context: Context) => context.messages.flatMap(message => message.content.map(part => part.kind === "text" ? part.text : "")).join("\n")
/** Words that keep the turn open ride with a call: the cut words makes a limited generation without a call a rejection. */
const ongoing = (words: string): Generation => ({ items: [{ kind: "text", text: words }, { kind: "call", tool: "store", arguments: { value: words.slice(0, 64) } }], finishReason: "tool" })
/** The call's receipt lands, so the line stands ready again as it did after words alone. */
const landed = (processor: Processor, memory: Memory, head: Address): Address => {
  const state = processor.state(head)
  return state.status === "waiting" ? processor.result(head, state.tools[0]!.request, state.tools[0]!.slot, appendValue(memory, { ok: true })) : head
}
const fixture = () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, { objective: "original task" }))
  const old = processor.input(origin, [{ kind: "text", text: "old input" }])
  const answer = landed(processor, memory, processor.step(processor.state(old), ongoing("old response")))
  const fresh = processor.input(answer, [{ kind: "text", text: "fresh input" }])
  return { memory, processor, origin, old, answer, fresh }
}

test("base selects an inclusive window independently of invocation identity and restores on replay", () => {
  const { memory, processor, origin, fresh } = fixture()
  const before = processor.compile(fresh)
  assert.ok(processor.registers(fresh).base.equals(origin))
  const moved = processor.setBase(fresh, fresh)
  const context = processor.compile(moved)
  assert.equal(text(context), "fresh input")
  assert.equal(context.system, before.system)
  assert.equal(context.request, before.request)
  const state = processor.registers(moved)
  assert.ok(state.base.equals(fresh))
  assert.ok(state.head.equals(moved))
  assert.ok(state.sessid.equals(origin))
  assert.equal(state.frame, undefined)
  assert.deepEqual(processor.compile(fresh), before, "a base write cannot modify its predecessor")
  const restored = volatileMemory()
  const head = importBundle(restored, exportBundle(memory, moved))
  assert.deepEqual(new Processor(restored, options).registers(head), state)
  assert.deepEqual(new Processor(restored, options).compile(head), context)
  const reset = processor.setBase(moved, origin)
  assert.deepEqual(processor.compile(reset), before, "the retained graph supports moving the boundary back")
})

test("child frames start at their own head and base does not transfer execution ownership", () => {
  const { memory, processor, origin, fresh } = fixture()
  const worker = descriptor(memory, "worker")
  const operand = processor.input(fresh, [{ kind: "data", address: worker, mediaType: "application/octet-stream" }])
  const moved = processor.setBase(operand, fresh)
  const launched = processor.step(processor.state(moved), ScriptedModel.call("call", { tool: reference(worker), argument: { n: 3 } }))
  const child = processor.state(launched).children[0]!
  const childRegisters = processor.registers(child.head)
  assert.ok(childRegisters.base.equals(child.frame))
  assert.ok(childRegisters.head.equals(child.frame))
  assert.ok(childRegisters.sessid.equals(origin))
  assert.equal(pinnedArgument(processor.compile(child.head)), '{"n":3}', "the child's task is pinned in its system text")
  assert.doesNotMatch(text(processor.compile(child.head)), /fresh input|old input/)
  const inherited = processor.setBase(child.head, fresh)
  assert.match(text(processor.compile(inherited)), /fresh input/)
  const inheritedContext = processor.compile(inherited)
  // The inherited conversation is one message of data: it opens with the caller's frozen window quoted under its roles and closes with the boundary.
  const end = inheritedContext.messages.findIndex(message => message.content.some(part => part.kind === "text" && part.text.startsWith("Inherited conversation from invocation") && part.text.includes("End of inherited conversation")))
  assert.ok(end >= 0)
  const boundary = inheritedContext.messages[end]!
  assert.ok("source" in boundary && boundary.source === "machine")
  assert.ok(boundary.content.some(part => part.kind === "text" && part.text.includes(`current invocation ${inheritedContext.request}`)))
  assert.ok(inheritedContext.messages[end + 1]!.content.some(part => part.kind === "text" && part.text.startsWith("Execute this invocation using your instructions.")), "the child's opening is outside the inherited history")
  assert.doesNotMatch(text(processor.compile(inherited)), /old input/)
  assert.equal(processor.state(inherited).children.length, 0)
  assert.throws(() => processor.setBase(child.head, origin), /current computation line/)
  const next = processor.input(launched, [{ kind: "text", text: "parent continues" }])
  const cut = processor.setBase(next, next)
  assert.equal(processor.state(cut).children.length, 1)
  const stopped = processor.step(processor.state(cut), ScriptedModel.say("waiting"))
  assert.equal(processor.status(stopped), "waiting")
  const completed = processor.step(processor.state(child.head), ScriptedModel.say("child result"))
  const joined = processor.join(processor.select(stopped, completed), completed)
  assert.equal(processor.status(joined), "ready")
  assert.ok(processor.registers(joined).base.equals(next))
  const result = processor.compile(joined)
  assert.match(text(result), /child result/)
  assert.doesNotThrow(() => responsesInput(result))
  assert.equal(result.messages.filter(message => "call" in message).length, 1)
})

test("base cannot split native tool pairs, select unrelated blocks or revive a stopped computation", async () => {
  const { memory, processor, fresh } = fixture()
  const requested = processor.step(processor.state(fresh), ScriptedModel.call("store", { value: 7 }))
  assert.throws(() => processor.setBase(requested, fresh), /ready computation/)
  const tool = processor.state(requested).tools[0]!
  const returned = processor.result(requested, tool.request, tool.slot, await tool.execute(memory, tool))
  assert.throws(() => processor.setBase(returned, returned), /complete message exchange/)
  const whole = processor.setBase(returned, requested)
  const context = processor.compile(whole)
  assert.deepEqual(context.messages.map(message => message.role), ["assistant", "tool"])
  assert.doesNotThrow(() => responsesInput(context))
  const unrelated = appendValue(memory, { unrelated: true })
  assert.throws(() => processor.setBase(whole, unrelated), /current computation line/)
  const foreign = processor.origin(descriptor(memory, "foreign"), appendValue(memory, {}))
  assert.throws(() => processor.setBase(whole, foreign), /current computation line/)
  const terminal = processor.step(processor.state(whole), ScriptedModel.say("done"))
  const compacted = processor.setBase(terminal, requested)
  assert.equal(processor.status(compacted), "terminal", "moving the completed window never revives the computation")
  assert.equal(new Processor(memory, options).state(compacted).status, "terminal", "replay derives the same completed state")
})

test("base cannot separate a deferred input from the generation preceding its delivery", () => {
  const { memory, processor, fresh } = fixture()
  const observed = processor.observation(fresh, appendValue(memory, {}))
  const snapshot = processor.state(observed)
  const incoming = processor.input(observed, [{ kind: "text", text: "arrived during generation" }])
  const output = landed(processor, memory, processor.step(snapshot, ongoing("response to earlier snapshot"), incoming))
  assert.throws(() => processor.setBase(output, incoming), /complete message exchange/)
  const safe = processor.input(output, [{ kind: "text", text: "next exchange" }])
  assert.equal(text(processor.compile(processor.setBase(safe, safe))), "next exchange")
})

test("displaced addresses lose direct authority, while standing blocks and explicit retained references survive", () => {
  const { memory, processor, origin } = fixture()
  const hidden = appendValue(memory, { hidden: true })
  const kept = appendValue(memory, { kept: true })
  const evidence = processor.input(origin, [{ kind: "data", address: hidden, mediaType: "application/json" }, { kind: "data", address: kept, mediaType: "application/json" }])
  const spoken = processor.step(processor.state(evidence), ongoing(`keep ${reference(kept)}`))
  const moved = processor.setBase(landed(processor, memory, spoken), spoken)
  const context = processor.compile(moved)
  assert.ok(!context.addresses.includes(hidden.toString()))
  assert.ok(context.addresses.includes(kept.toString()))
  assert.ok(memory.get(hidden))
  const refused = processor.step(processor.state(moved), ScriptedModel.call("load", { from: reference(hidden) }))
  assert.equal(readEvent(memory, refused).kind, "rejection")
})

test("a base write invalidates in-flight admission and old opaque continuation only", () => {
  const { memory, processor, fresh } = fixture()
  const continued = landed(processor, memory, processor.step(processor.state(fresh), { ...ongoing("recent answer"), continuation: { data: new Uint8Array([1, 2]), mediaType: "application/octet-stream" } }))
  const snapshot = processor.state(continued)
  const moved = processor.setBase(continued, fresh)
  assert.ok(processor.compile(moved).messages.every(message => message.role !== "assistant" || message.continuation === undefined))
  assert.throws(() => landed(processor, memory, processor.step(snapshot, ongoing("stale decision"), moved)), /cannot overtake another decision/)
  const newer = landed(processor, memory, processor.step(processor.state(moved), { ...ongoing("new answer"), continuation: { data: new Uint8Array([3, 4]), mediaType: "application/octet-stream" } }))
  assert.equal(processor.compile(newer).messages.filter(message => message.role === "assistant" && message.continuation !== undefined).length, 1)
})

test("Machine restoration consumes the recorded base without a second state owner", async () => {
  const { memory, processor, fresh } = fixture()
  const moved = processor.setBase(fresh, fresh)
  const heads = new VolatileHead()
  heads.compareExchange(undefined, moved)
  const machine = new Machine({ memory, heads, ...options, model: () => ({ generate: async context => {
    assert.match(text(context), /fresh input/)
    assert.doesNotMatch(text(context), /old response|original task/)
    // the task stands in the system region: the argument never leaves with the base
    assert.equal(pinnedArgument(context), '{"objective":"original task"}')
    return ScriptedModel.say("done")
  } }) })
  await machine.start()
  await machine.run(2)
  assert.ok(machine.registers.base.equals(fresh))
  assert.equal(machine.status, "terminal")
})

test("a rejection spells what it refused and prints nothing: the refused reference stays invisible on the next ask", () => {
  const { memory, processor, fresh } = fixture()
  const moved = processor.setBase(fresh, fresh)
  const hidden = appendValue(memory, { hidden: true })
  const refused = processor.step(processor.state(moved), ScriptedModel.say(`see ${reference(hidden)}`))
  const first = readEvent(memory, refused)
  assert.ok(first.kind === "rejection" && first.reason.includes(reference(hidden)), "the rejection names the invisible reference")
  const context = processor.compile(refused)
  assert.ok(!context.addresses.includes(hidden.toString()), "the rejection's spelling minted no visibility")
  assert.equal(readEvent(memory, processor.step(processor.state(refused), ScriptedModel.say(`see ${reference(hidden)}`))).kind, "rejection", "the same words are refused again")
})
