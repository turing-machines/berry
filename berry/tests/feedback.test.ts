import assert from "node:assert/strict"
import test from "node:test"
import { compatibleMessages, assertRequestBytes } from "../adapters/openai-compatible.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue, reference } from "../processor/invocation.ts"
import type { Context, Model } from "../processor/model.ts"
import { Processor } from "../processor/processor.ts"
import { appendEvent, readEvent } from "../processor/record.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"

const options = { resultBytes: 4096 }
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []): Address => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const observation = (context: Context) => context.messages.findLast(message => message.role === "user" && message.source === "machine")
const reading = (context: Context) => {
  const part = observation(context)?.content.at(-1)
  assert.ok(part?.kind === "data")
  return jsonObject(decodeJson(part.data), "observation")
}

test("observations are addressed evidence for one decision and survive Bundle replay", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const argument = appendValue(memory, { n: 3 })
  const origin = processor.origin(descriptor(memory, "root"), argument)
  const value = appendValue(memory, { elapsedMilliseconds: 25 })
  const observed = processor.observation(origin, value)
  const context = processor.compile(observed)
  assert.match(JSON.stringify(observation(context)?.content), new RegExp(reference(value)))
  assert.deepEqual(reading(context), { elapsedMilliseconds: 25 })
  assert.deepEqual(context.messages.slice(0, -1), processor.compile(origin).messages)
  assert.ok(!context.addresses.includes(observed.toString()))
  assert.ok(!context.addresses.includes(origin.toString()))
  assert.equal(processor.registers(observed).base.toString(), origin.toString())
  const bundle = exportBundle(memory, observed)
  const restored = volatileMemory()
  const head = importBundle(restored, bundle)
  assert.deepEqual(new Processor(restored, options).compile(head), context)
  assert.deepEqual(processor.compile(observed), context)
  assert.deepEqual(exportBundle(memory, observed), bundle)

  const advanced = processor.step(processor.state(observed), { items: [{ kind: "text", text: "continue" }], finishReason: "limit" })
  assert.equal(observation(processor.compile(advanced)), undefined)
  const next = processor.observation(advanced, appendValue(memory, { elapsedMilliseconds: 50 }))
  assert.deepEqual(reading(processor.compile(next)), { elapsedMilliseconds: 50 })
  assert.equal(processor.compile(next).messages.length, 3)
  assert.equal(processor.trace(next).events.filter(({ event }) => event.kind === "observation").length, 2)

  const clipped = new Processor(memory, { resultBytes: 16 }).compile(observed)
  const preview = observation(clipped)?.content.at(-1)
  assert.ok(preview?.kind === "text")
  assert.match(preview.text, /continue with load/)
  assert.ok(clipped.addresses.includes(value.toString()))
})

test("observation cannot complete a pending batch or reopen a terminal computation", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const value = appendValue(memory, { temperature: 42 })
  const pending = processor.step(processor.state(origin), ScriptedModel.call("store", { value: 7 }))
  const terminal = processor.step(processor.state(origin), ScriptedModel.say("done"))
  for (const head of [pending, terminal]) {
    assert.throws(() => processor.observation(head, value), /ready computation/)
    const invalid = appendEvent(memory, { kind: "observation", predecessor: head, value })
    assert.throws(() => new Processor(memory, options).state(invalid), /ready computation/)
  }
})

test("Machine records shared admissions and local frame measurements before every generation", async () => {
  const memory = volatileMemory()
  const a = descriptor(memory, "a")
  const b = descriptor(memory, "b")
  const root = descriptor(memory, "root", [a, b])
  const contexts: Context[] = []
  let clock = 100
  const model: Model = { generate: async (context) => {
    contexts.push(context)
    assert.deepEqual(new Processor(memory, options).compile(modelHeads.get(context.request)!), context)
    const completed = context.messages.filter(message => message.role === "tool")
    if (context.system === "root" && completed.length === 0) return ScriptedModel.bundle({ tool: "a", args: { n: 1 } }, { tool: "b", args: { n: 2 } })
    if (context.system === "root") assert.equal(completed.length, 2)
    return ScriptedModel.say(context.system)
  } }
  const modelHeads = new Map<string, Address>()
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, frameSteps: 3, clock: () => { clock += 10; return clock }, model: (_target, registers) => {
    const context = new Processor(memory, options).compile(registers.head)
    modelHeads.set(context.request, registers.head)
    // Publication makes each child's observation reachable from the root before dispatch.
    const restored = volatileMemory()
    importBundle(restored, machine.export())
    assert.ok(restored.get(registers.head))
    return model
  } })
  const start = machine.start(exportBundle(memory, root), appendValue(memory, {})).head
  await machine.run(8)
  assert.equal(contexts.length, 4)
  for (const [index, context] of contexts.entries()) {
    const observation = reading(context)
    const run = jsonObject(observation["run"], "run")
    const computation = jsonObject(observation["computation"], "computation")
    assert.equal(run["start"], start.toString())
    assert.deepEqual(run["modelSteps"], { admitted: index + 1, limit: 8, remaining: 7 - index, shared: true })
    assert.equal(run["elapsedMilliseconds"], (index + 1) * 10)
    assert.equal(observation["currentGenerationIncluded"], true)
    assert.equal(computation["request"], context.request)
    assert.deepEqual(computation["modelSteps"], context.system === "root" ? { admitted: index === 0 ? 1 : 2 } : { admitted: 1, limit: 3, remaining: 2 })
    assert.equal(context.messages.filter(message => message.role === "user" && message.source !== "machine").length, 1)
    const native = compatibleMessages(context)
    assert.equal(native.filter(message => JSON.stringify(message.content).includes("Machine observation")).length, 1)
    assert.equal(native.at(-1)?.role, "user")
  }
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "observation").length, 4)
  assert.equal(observation(machine.compile()), undefined)
})

test("resuming after an interrupted generation retains the sample and resets run budgets", async () => {
  const memory = volatileMemory()
  const heads = new VolatileHead()
  const root = descriptor(memory, "root")
  let sampled: Context | undefined
  const abort = new AbortController()
  const machine = new Machine({ memory, heads, ...options, model: () => ({ generate: async context => {
    sampled = context
    abort.abort(new Error("interrupted"))
    throw abort.signal.reason
  } }) })
  machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await assert.rejects(machine.run(8, abort.signal), /interrupted/)
  assert.equal(readEvent(memory, machine.head).kind, "observation")
  assert.deepEqual(machine.compile(), sampled)
  const previous = machine.head
  const model = new ScriptedModel([ScriptedModel.say("done")])
  const restored = new Machine({ memory, heads, ...options, model: () => model })
  restored.start()
  await restored.run(4)
  const context = model.contexts[0]!
  const run = jsonObject(reading(context)["run"], "run")
  assert.equal(run["start"], previous.toString())
  assert.deepEqual(run["modelSteps"], { admitted: 1, limit: 4, remaining: 3, shared: true })
  assert.equal(run["elapsedMilliseconds"], undefined)
  assert.equal(context.request, sampled?.request)
  assert.equal(context.messages.length, 2)
  assert.equal(restored.trace().events.filter(({ event }) => event.kind === "observation").length, 2)
})

test("provider feedback follows a complete native batch and counts toward request admission", () => {
  const context: Context = {
    request: "invocation", system: "program", tools: [], addresses: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "argument" }] },
      { role: "assistant", content: [], calls: [{ id: "c1", tool: "read", args: {} }] },
      { role: "tool", call: "c1", address: "result", content: [{ kind: "text", text: "read evidence" }] },
      { role: "user", source: "machine", content: [{ kind: "text", text: "observed state" }] },
    ],
  }
  const messages = compatibleMessages(context)
  assert.deepEqual(messages.map(message => message.role), ["system", "user", "assistant", "tool", "user"])
  assert.equal(messages.at(-1)?.content, "observed state", "the adapter adds no Machine policy or wording")
  assert.throws(() => compatibleMessages({ ...context, messages: context.messages.filter(message => message.role !== "tool") }), /completion of a provider tool-call batch/)
  const without = { ...context, messages: context.messages.slice(0, -1) }
  const baseline = { model: "model", messages: compatibleMessages(without) }
  const bound = Buffer.byteLength(JSON.stringify(baseline))
  assertRequestBytes(baseline, bound)
  assert.throws(() => assertRequestBytes({ ...baseline, messages }, bound), /request exceeds/)
})

test("invalid clocks fail without dispatch and do not hold Machine lifecycle", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([])
  let clock = NaN
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, clock: () => clock, model: () => model })
  machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await assert.rejects(machine.run(4), /finite milliseconds/)
  assert.equal(model.contexts.length, 0)
  clock = 10
  await machine.run(4)
  assert.equal(model.contexts.length, 1)
})

test("cancellation at observation publication prevents provider dispatch", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([])
  const abort = new AbortController()
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model })
  machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const unsubscribe = machine.subscribe(() => abort.abort(new Error("cancelled at publication")))
  await assert.rejects(machine.run(4, abort.signal), /cancelled at publication/)
  unsubscribe()
  assert.equal(readEvent(memory, machine.head).kind, "observation")
  assert.equal(model.contexts.length, 0)
  await machine.run(4)
  assert.equal(model.contexts.length, 1)
})
