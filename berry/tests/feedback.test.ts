import { systemOf } from "../scripts/eval-value.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { responsesInput, assertRequestBytes } from "../adapters/models/responses/responses-codec.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, exactArguments, type Tool } from "../processor/invocation.ts"
import { reference, resolveReference } from "../processor/references.ts"
import { span } from "../processor/gauge.ts"
import type { Context, Model } from "../model.ts"
import { isObservation } from "../processor/compile.ts"
import { Processor } from "../processor/processor.ts"
import { appendEvent, readEvent } from "../processor/record.ts"
import { computationStart } from "../processor/registers.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { pendingCalls, resultMessages, spelled, spoken } from "../scripts/eval-value.ts"
import { REASONING_WALL_REASON } from "../model.ts"

const options = { resultBytes: 4096 }
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []): Address => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const observation = (context: Context) => context.messages.find(isObservation)
/** the gauge speaks: the window carries the sample as words; the sample itself stands at the observation address. */
const reading = (memory: Memory, context: Context) => {
  const text = (observation(context)?.content ?? []).map((part) => part.kind === "text" ? part.text : "").join("\n")
  const token = /\*\*This observation's data\.\*\* (sha256:[0-9a-f]+)/.exec(text)?.[1]
  assert.ok(token !== undefined)
  const address = resolveReference(context.addresses, token)
  assert.ok(address !== undefined)
  const block = memory.get(address)
  assert.ok(block !== undefined)
  return jsonObject(decodeJson(block.data()), "observation")
}
const runningInvocations = (context: Context) => {
  const part = observation(context)?.content[1]
  if (part?.kind !== "text" || !part.text.startsWith("{")) return []
  const entries = jsonObject(parseJson(part.text), "execution snapshot")["runningInvocations"]
  assert.ok(Array.isArray(entries))
  return entries.map(entry => jsonObject(entry, "running invocation"))
}

test("observation identifies each running call and argument, isolates frames, and drops delivered children", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [worker])
  const artifact = appendValue(memory, { privateChildData: "do not unfold this artifact" })
  const argument = { n: 0, artifact: reference(artifact) }
  const origin = processor.origin(root, appendValue(memory, argument))
  const launched = processor.step(processor.state(origin), ScriptedModel.bundle(
    { tool: "worker", args: argument }, { tool: "worker", args: argument },
  ))
  const sample = appendValue(memory, { elapsedMilliseconds: 1 })
  const head = processor.observation(launched, sample)
  const context = processor.compile(head)
  const calls = context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : [])
  assert.equal(calls.length, 2)
  assert.deepEqual(runningInvocations(context), calls.map(call => spoken(context, {
    invocation: call.id, tool: "worker", target: reference(worker),
    argumentAddress: reference(appendValue(memory, argument)), args: argument,
  })))
  assert.notEqual(calls[0]!.id, calls[1]!.id)
  assert.doesNotMatch(JSON.stringify(observation(context)), /privateChildData/)
  const children = processor.state(head).children
  const childObservation = processor.observation(children[0]!.head, sample)
  assert.deepEqual(runningInvocations(processor.compile(childObservation)), [], "a child does not inherit its parent's running work")

  const finished = processor.step(processor.state(children[1]!.head), ScriptedModel.say("second finished"))
  const joined = processor.join(processor.select(head, finished), finished)
  const next = processor.observation(joined, sample)
  assert.deepEqual(runningInvocations(processor.compile(next)), runningInvocations(context).slice(0, 1))
  assert.deepEqual(processor.compile(head), context, "later arrivals do not rewrite an admitted snapshot")
  assert.doesNotThrow(() => responsesInput(processor.compile(next)))
  const restored = volatileMemory()
  const restoredHead = importBundle(restored, exportBundle(memory, next))
  assert.deepEqual(new Processor(restored, options).compile(restoredHead), processor.compile(next))
})

test("running argument previews share a bound and preserve raw-call identity and load operands", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 64 })
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root")
  const large = appendValue(memory, { query: "x".repeat(1000) })
  const empty = appendValue(memory, {})
  const origin = processor.origin(root, appendValue(memory, { worker: reference(worker), large: reference(large), empty: reference(empty) }))
  const launched = processor.step(processor.state(origin), ScriptedModel.bundle(
    { tool: "call", args: { tool: reference(worker), argument: reference(large) } },
    { tool: "call", args: { tool: reference(worker), argument: reference(empty) } },
  ))
  const head = processor.observation(launched, appendValue(memory, {}))
  const context = processor.compile(head)
  const entries = runningInvocations(context)
  assert.equal(entries.length, 2, "exhausting the preview allowance never hides pending work")
  assert.ok(entries.every(entry => entry["tool"] === "worker" && entry["target"] === spelled(context, worker)))
  const first = entries[0]!
  assert.equal(first["argumentAddress"], spelled(context, large))
  assert.equal(typeof first["argsPreview"], "string")
  assert.match(first["argsPreview"] as string, /1 lines · showing lines 1:1 · line 1 is 1012 bytes and is shown to its 64th byte; continue with load .*"start_byte":64/, "a clipped argument supplies a continuation at its first unshown byte")
  assert.doesNotMatch(first["argsPreview"] as string, /x{100}/)
  assert.ok(entries.every(entry => !Object.hasOwn(entry, "args")), "a preview or omitted value is never an operand")
  assert.deepEqual(first["load"], { from: spelled(context, large) })
  assert.equal(entries[1]!["argumentAddress"], spelled(context, empty))
  assert.equal(entries[1]!["argsPreview"], undefined)
  assert.deepEqual(entries[1]!["load"], { from: spelled(context, empty) })
  const reading = processor.step(processor.state(head), ScriptedModel.call("load", { from: reference(empty) }))
  assert.equal(readEvent(memory, reading).kind, "output", "the unshown argument remains readable")
  const restored = volatileMemory()
  const restoredHead = importBundle(restored, exportBundle(memory, head))
  assert.deepEqual(new Processor(restored, { resultBytes: 64 }).compile(restoredHead), context)
})

test("observation args retain exact values without adding or interpreting metadata wrappers", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const worker = descriptor(memory, "worker")
  const values = [null, false, 0, "hello", [], {}, { address: "user address", value: { n: 3 } }].map(value => ({ value }))
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, { worker: reference(worker) }))
  const launched = processor.step(processor.state(origin), ScriptedModel.bundle(...values.map(argument => ({
    tool: "call", args: { tool: reference(worker), argument },
  }))))
  const context = processor.compile(processor.observation(launched, appendValue(memory, {})))
  const entries = runningInvocations(context)
  assert.deepEqual(entries.map(entry => entry["args"]), values)
  for (const entry of entries) {
    assert.ok(Object.hasOwn(entry, "args"), "null and false are present operands, not omitted previews")
    assert.equal(spelled(context, appendValue(memory, entry["args"]!)), entry["argumentAddress"], "args alone reconstructs the original argument Block")
    assert.ok(!Object.hasOwn(entry, "argsPreview") && !Object.hasOwn(entry, "load"))
  }
})

test("operand failures expose the complete field mismatch without interpreting a wrapper", () => {
  assert.throws(() => exactArguments({ arguments: '{"from":"some-address"}' }, ["from"], ["start_line", "end_line"]), {
    message: 'missing argument: from; unknown argument: arguments. Required fields: ["from"]. Optional fields: ["start_line","end_line"]. Received fields: ["arguments"].',
  })
  assert.doesNotThrow(() => exactArguments({ value: null }, ["value"]))
  assert.doesNotThrow(() => exactArguments({ value: false }, ["value"]))
})

test("observations are addressed evidence for one decision and survive Bundle replay", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const argument = appendValue(memory, { n: 3 })
  const origin = processor.origin(descriptor(memory, "root"), argument)
  const value = appendValue(memory, { elapsedMilliseconds: 25 })
  const observed = processor.observation(origin, value)
  const context = processor.compile(observed)
  assert.match(JSON.stringify(observation(context)?.content), new RegExp(spelled(context, value)), "the observation names its address as the window speaks")
  assert.ok(observation(context)?.content.every(part => part.kind === "text"), "the sample rides as words; its address is spoken in the preamble")
  assert.deepEqual(reading(memory, context), { elapsedMilliseconds: 25 })
  assert.deepEqual(context.messages.slice(0, -1), processor.compile(origin).messages)
  assert.ok(!context.addresses.includes(observed.toString()))
  assert.ok(!context.addresses.includes(origin.toString()))
  assert.equal(computationStart(processor.registers(observed)).toString(), origin.toString())
  const bundle = exportBundle(memory, observed)
  const restored = volatileMemory()
  const head = importBundle(restored, bundle)
  assert.deepEqual(new Processor(restored, options).compile(head), context)
  assert.deepEqual(processor.compile(observed), context)
  assert.deepEqual(exportBundle(memory, observed), bundle)

  const called = processor.step(processor.state(observed), { items: [{ kind: "text", text: "continue" }, { kind: "call", tool: "store", arguments: { value: "continue" } }], finishReason: "tool" })
  const pending = processor.state(called)
  assert.equal(pending.status, "waiting")
  const advanced = processor.result(called, pending.status === "waiting" ? pending.tools[0]!.request : origin, pending.status === "waiting" ? pending.tools[0]!.slot : 0, appendValue(memory, { ok: true }))
  assert.equal(observation(processor.compile(advanced)), undefined)
  const next = processor.observation(advanced, appendValue(memory, { elapsedMilliseconds: 50 }))
  assert.deepEqual(reading(memory, processor.compile(next)), { elapsedMilliseconds: 50 })
  assert.equal(processor.compile(next).messages.length, 4, "input, the words with their call, the receipt, the observation")
  assert.equal(processor.trace(next).events.filter(({ event }) => event.kind === "observation").length, 2)

  // a sample the gauge cannot speak rides as data, clipped as any value is
  const mute = appendValue(memory, { sample: "1234567890abc" })
  const clipped = new Processor(memory, { resultBytes: 16 }).compile(processor.observation(origin, mute))
  // The data address stands last; the mute sample's projection rides before it.
  const preview = observation(clipped)?.content.at(-2)
  assert.ok(preview?.kind === "text")
  assert.match(preview.text, /1 lines · showing lines 1:1 · line 1 is 26 bytes and is shown to its 16th byte; continue with load .*"start_byte":16/, "a clipped observation remains fully readable through memory")
  assert.ok(clipped.addresses.includes(mute.toString()))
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
    if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
    const completed = resultMessages(context)
    if (systemOf(context) === "root" && completed.length === 0) return ScriptedModel.bundle({ tool: "a", args: { n: 1 } }, { tool: "b", args: { n: 2 } })
    if (systemOf(context) === "root") assert.equal(completed.length, 2)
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
  const start = (await machine.start(exportBundle(memory, root), appendValue(memory, {}))).head
  await machine.run(8)
  assert.equal(contexts.length, 5)
  const localSteps = new Map<string, number>()
  for (const [index, context] of contexts.entries()) {
    const observation = reading(memory, context)
    const run = jsonObject(observation["run"], "run")
    const computation = jsonObject(observation["computation"], "computation")
    assert.equal(run["start"], start.toString())
    assert.deepEqual(run["modelSteps"], { admitted: index + 1, limit: 8, remaining: 7 - index, shared: true })
      // the clock is read at the run's start, at each admission, at each generation's end (the pace measure) and by
    // a tool that waits; children generate concurrently, so only the order is fixed
    assert.ok((run["elapsedMilliseconds"] as number) > (index === 0 ? 0 : (jsonObject(reading(memory, contexts[index - 1]!)["run"], "run")["elapsedMilliseconds"] as number)))
    assert.equal(observation["currentGenerationIncluded"], true)
    assert.equal(computation["request"], context.request)
    const admitted = (localSteps.get(context.request) ?? 0) + 1
    localSteps.set(context.request, admitted)
    assert.deepEqual(computation["modelSteps"], systemOf(context) === "root" ? { admitted } : { admitted, limit: 3, remaining: 3 - admitted })
    assert.equal(context.messages.filter(message => message.role === "user" && !("source" in message)).length, 1)
    const native = responsesInput(context)
    assert.equal(native.filter(message => JSON.stringify(message).includes("Machine observation for invocation")).length, 1)
    const tail = native.at(-1)
    assert.ok(tail?.type === "function_call_output" || (tail?.type === "message" && tail.role === "user"), "the observation annotates the tail without interrupting native tool continuation")
    if (context.messages.at(-2)?.role === "tool") assert.equal(tail?.type, "function_call_output")
  }
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "observation").length, contexts.length)
  assert.equal(observation(machine.compile()), undefined)
})

test("each compiled window extends the previous one minus its observation: nothing mutable precedes the conversation", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.call("store", { value: 1 }), ScriptedModel.call("store", { value: 2 }), ScriptedModel.say("done")])
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, clock: (() => { let now = 0; return () => now += 10 })() })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(8)
  assert.equal(model.contexts.length, 3)
  for (const [index, context] of model.contexts.entries()) {
    const native = responsesInput(context)
    assert.ok(isObservation(context.messages.at(-1)!), "the observation is the last message")
    assert.equal(native.filter(item => JSON.stringify(item).includes("Machine observation for invocation")).length, 1)
    if (index === 0) continue
    const previous = model.contexts[index - 1]!
    const prefix = responsesInput({ ...previous, messages: previous.messages.filter(message => !isObservation(message)) })
    assert.deepEqual(native.slice(0, prefix.length), prefix, `window ${index} keeps window ${index - 1} as its byte-identical prefix`)
  }
})

test("one clock: under a deadline instant every run's observation counts the same wall clock down beside the steps", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.call("store", { value: 1 }), ScriptedModel.say("done"), ScriptedModel.say("again")])
  let now = 0
  const reads: number[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, clock: () => { now += 250; reads.push(now); return now }, deadlineAt: 10_000 })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(4)
  const run = jsonObject(reading(memory, model.contexts[1]!)["run"], "run")
  const wall = jsonObject(run["wallClock"], "wallClock")
  assert.ok((run["elapsedMilliseconds"] as number) > 0)
  // reads: the run's start, the door of the first cycle, the first admission, its generation's end, the door of the
  // second cycle (where the pace is measured), the second admission
  assert.equal(wall["remainingMilliseconds"], 10_000 - reads[5]!, "remaining is measured from the instant, not from the run's start")
  await machine.input([{ kind: "text", text: "more" }])
  await machine.run(2)
  const second = jsonObject(reading(memory, model.contexts[2]!)["run"], "run")
  assert.ok((second["elapsedMilliseconds"] as number) < 1000, "a second run's elapsed is its own")
  // reads: the second generation's end, the second run's start, the door, the third admission
  assert.equal(jsonObject(second["wallClock"], "wallClock")["remainingMilliseconds"], 10_000 - reads[9]!, "a second run under the same deadline sees the same clock, not a fresh budget")
  const undated = new ScriptedModel([ScriptedModel.say("done")])
  const free = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => undated, clock: () => now += 250 })
  await free.start(exportBundle(memory, root), appendValue(memory, {}))
  await free.run(2)
  assert.equal(jsonObject(reading(memory, undated.contexts[0]!)["run"], "run")["wallClock"], undefined, "no deadline, no gauge")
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
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await assert.rejects(machine.run(8, abort.signal), /interrupted/)
  assert.equal(readEvent(memory, machine.head).kind, "observation")
  assert.deepEqual(machine.compile(), sampled)
  const previous = machine.head
  const model = new ScriptedModel([ScriptedModel.say("done")])
  const restored = new Machine({ memory, heads, ...options, model: () => model })
  await restored.start()
  await restored.run(4)
  const context = model.contexts[0]!
  const run = jsonObject(reading(memory, context)["run"], "run")
  assert.equal(run["start"], previous.toString())
  assert.deepEqual(run["modelSteps"], { admitted: 1, limit: 4, remaining: 3, shared: true })
  assert.equal(run["elapsedMilliseconds"], undefined)
  assert.equal(context.request, sampled?.request)
  assert.equal(context.messages.length, 2)
  assert.equal(restored.trace().events.filter(({ event }) => event.kind === "observation").length, 2)
})

test("the machine observation annotates the final receipt and counts toward request admission", () => {
  const context: Context = {
    request: "invocation", system: "instructions", tools: [], addresses: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "argument" }] },
      { role: "assistant", content: [], calls: [{ id: "c1", tool: "read", args: {} }] },
      { role: "tool", call: "c1", address: "result", content: [{ kind: "text", text: "read evidence" }] },
      { role: "user", source: "machine", observation: true, content: [{ kind: "text", text: "observed state" }] },
    ],
  }
  const messages = responsesInput(context)
  assert.deepEqual(messages.map(message => message.type), ["message", "function_call", "function_call_output"])
  const observed = messages.at(-1)
  assert.ok(observed?.type === "function_call_output")
  assert.equal(observed.output, "[result]\nread evidence\n\nobserved state", "the adapter adds no Machine policy or wording")
  assert.throws(() => responsesInput({ ...context, messages: context.messages.filter(message => message.role !== "tool") }), /tool-call batch/)
  const without = { ...context, messages: context.messages.slice(0, -1) }
  const baseline = { model: "model", input: responsesInput(without) }
  const bound = Buffer.byteLength(JSON.stringify(baseline))
  assertRequestBytes(baseline, bound)
  assert.throws(() => assertRequestBytes({ ...baseline, input: messages }, bound), /request exceeds/)
})

test("only a sampling marker annotates receipts; machine events retain their own turn and media stay intact", () => {
  const context: Context = {
    request: "invocation", system: "instructions", tools: [], addresses: [],
    messages: [
      { role: "user", content: [{ kind: "text", text: "task" }] },
      { role: "assistant", content: [], calls: [{ id: "c1", tool: "capture", args: {} }] },
      { role: "tool", call: "c1", address: "receipt", content: [{ kind: "data", address: "picture", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }] },
      { role: "user", source: "machine", address: "sample", observation: true, content: [{ kind: "text", text: "Machine observation" }] },
    ],
  }
  const original = JSON.stringify(context)
  const wire = responsesInput(context, { provider: "openrouter", model: "fixture", endpoint: "fixture", modalities: { input: ["text", "image"], output: ["text"] } })
  const receipt = wire.at(-1)
  assert.ok(receipt?.type === "function_call_output")
  assert.equal(receipt.call_id, "call_0")
  assert.ok(Array.isArray(receipt.output))
  assert.ok(receipt.output.some(part => part.type === "input_image" && part.image_url === "data:image/png;base64,AQID"))
  assert.deepEqual(receipt.output.at(-1), { type: "input_text", text: "[sample]\nMachine observation" })
  assert.equal(JSON.stringify(context), original, "encoding never mutates the portable window")
  const event = responsesInput({ ...context, messages: [...context.messages.slice(0, -1), { role: "user", source: "machine", content: [{ kind: "text", text: "Child started" }] }] }).at(-1)
  assert.ok(event?.type === "message" && event.role === "user", "real asynchronous machine events are not samples")
  const initial = responsesInput({ ...context, messages: [context.messages[0]!, context.messages.at(-1)!] })
  assert.equal(initial.length, 1, "the sample does not create an extra user turn before the first decision either")
})

test("invalid clocks fail without dispatch and do not hold Machine lifecycle", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.say("done")])
  let clock = NaN
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, clock: () => clock, model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await assert.rejects(machine.run(4), /finite milliseconds/)
  assert.equal(model.contexts.length, 0)
  clock = 10
  await machine.run(4)
  assert.equal(model.contexts.length, 1)
})

test("cancellation at observation publication prevents provider dispatch", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.say("done")])
  const abort = new AbortController()
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const unsubscribe = machine.subscribe(() => abort.abort(new Error("cancelled at publication")))
  await assert.rejects(machine.run(4, abort.signal), /cancelled at publication/)
  unsubscribe()
  assert.equal(readEvent(memory, machine.head).kind, "observation")
  assert.equal(model.contexts.length, 0)
  await machine.run(4)
  assert.equal(model.contexts.length, 1)
})

test("the clock's zero reserves the return: within the reserve the next generation is the last and tool-less; at zero nothing is admitted", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.call("store", { value: 1 }), ScriptedModel.say("words at the reserve"), ScriptedModel.say("never admitted")])
  let now = 0
  const events: string[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, clock: () => now += 400, deadlineAt: 3_200, returnReserveMs: 1_000, observe: (event) => { events.push(event.kind) } })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(6)
  const first = reading(memory, model.contexts[0]!)
  assert.equal(jsonObject(first["computation"], "computation")["lastGeneration"], undefined, "above the reserve the generation is ordinary")
  const second = reading(memory, model.contexts[1]!)
  assert.equal(jsonObject(second["computation"], "computation")["lastGeneration"], true, "within the reserve the observation names the last generation")
  assert.equal(model.contexts[1]!.toolChoice, "none", "the last generation accepts no call: its words are the return")
  assert.equal(machine.status, "terminal")
  const again = new ScriptedModel([ScriptedModel.say("never admitted")])
  now = 0
  const late = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => again, clock: () => now += 5_000, deadlineAt: 2_400, observe: (event) => { events.push(event.kind) } })
  await late.start(exportBundle(memory, root), appendValue(memory, {}))
  await late.run(3)
  assert.equal(again.contexts.length, 0, "at zero no generation is admitted")
  assert.ok(events.includes("machine.exhausted"), "the machine names the clock's zero")
})

test("the gauge speaks: the observation rides the window as words in the model's units, the sample stands as data at its address", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.call("store", { value: 1 }), ScriptedModel.say("done")])
  let now = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, clock: () => now += 1_000, deadlineAt: 600_000, returnReserveMs: 15_000, live: () => [{ process: "abc:0", state: "running", ms: 1200, outputBytes: 40 }, { process: `${"d".repeat(64)}:0`, command: "cd /app && make -j4 all 2>&1 | tail -50", state: "exited", code: 2, signal: null, ms: 5300, outputBytes: 0, journal: "/logs/j/dddd:0" }] })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(4)
  const parts = observation(model.contexts[1]!)!.content
  assert.ok(parts.every(part => part.kind === "text"), "the gauge is words, not data")
  const words = parts.map(part => part.kind === "text" ? part.text : "").join("\n")
  assert.ok(!words.includes("Milliseconds") && !words.includes("modelSteps") && !words.includes("runningInvocations"), `no field name or millisecond in the window: ${words}`)
  assert.match(words, /\*\*Clock\.\*\* 9 min 5[0-9] s remain, the last 1[0-9] s reserved for the return; this run has spent [0-9.]+ s since the last input\./)
  assert.match(words, /\*\*Pace\.\*\* A generation with its tools costs [0-9.]+ s on median, [0-9.]+ s at most, over 1 so far; about [0-9,]+ more fit before the reserve\./, "the pace is the round trip between admissions")
  assert.match(words, /\*\*Generations\.\*\* This is the frame's 2nd; the run's 2nd of 4, 2 more, shared by every frame\./)
  assert.match(words, /\*\*Processes this machine holds\.\*\* Bytes said are stdout and stderr; `stdin \{process\}` reads on, `stop` ends\.\n\n\| process \| line \| running for \| said \| since the last look \|\n\|---\|---\|---\|---\|---\|\n\| abc:0 \|  \| 1\.2 s \| 40 B \|  \|/, "a live process is a table row")
  assert.match(words, /\*\*Ended since the last observation\.\*\* No stdin, no stop; the journal keeps what it said\.\n\n\| process \| line \| exit \| after \| said \| journal \|\n\|---\|---\|---\|---\|---\|---\|\n\| dddddddddddd:0 \| cd \/app && make -j4 all 2>&1 \\\| tail -50 \| 2 \| 5\.3 s \| 0 B \| \/logs\/j\/dddd:0 \|/, "a death is a fact at the tail, a table row spoken short with the line it ran, the pipe escaped")
  const sample = reading(memory, model.contexts[1]!)
  assert.deepEqual(jsonObject(jsonObject(sample["run"], "run")["pace"], "pace"), { generations: 1, medianMs: 3000, longestMs: 3000 }, "the record keeps the numbers: the round trip between admissions, three reads of a clock that ticks per read")
  assert.equal(span(219_282), "3 min 39 s")
  assert.equal(span(3_600_000), "1 h")
  assert.equal(span(7_200), "7.2 s")
})

test("the reserve is measured: the return's reserve is the constant plus a generation at this machine's measured pace", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.call("store", { value: 1 }), ScriptedModel.call("store", { value: 2 }), ScriptedModel.call("store", { value: 3 }), ScriptedModel.say("words at the measured reserve")])
  let now = 0
  // every clock read costs 1 s (the run's start, the door of each cycle, each admission, each generation's end,
  // each tool's remaining clock): a generation's model time is measured at 1 s from its admission to its end, so
  // the reserve, the return's cost, is 1 s with a constant of zero; admissions stand 4 s apart (3, 7, 11, 15), so
  // the fourth admission, at 1.0 s remaining, is under the measured reserve and is the last, tool-less generation
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, clock: () => now += 1_000, deadlineAt: 16_000, returnReserveMs: 0 })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(8)
  assert.equal(model.contexts.length, 4)
  for (const context of model.contexts.slice(0, 3)) assert.equal(context.toolChoice, undefined, "above the measured reserve the generation is ordinary")
  const last = model.contexts[3]!
  assert.equal(last.toolChoice, "none", "at 1.0 s remaining with a 1 s return the generation is the last")
  assert.equal(jsonObject(jsonObject(reading(memory, last)["run"], "run")["wallClock"], "wallClock")["reserveMilliseconds"], 1_000, "the reserve is the return's cost: the median model time of productive generations, not the round trip with its tools and waits")
  assert.equal(machine.status, "terminal")
})

test("the observation names what lives: what the composition holds alive rides the observation as processes", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.say("done")])
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, live: () => [{ process: "abc:0", state: "running", ms: 1200, outputBytes: 40 }] })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(2)
  assert.deepEqual(reading(memory, model.contexts[0]!)["processes"], [{ process: "abc:0", state: "running", ms: 1200, outputBytes: 40 }])
  const quiet = new ScriptedModel([ScriptedModel.say("done")])
  const none = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => quiet, live: () => [] })
  await none.start(exportBundle(memory, root), appendValue(memory, {}))
  await none.run(2)
  assert.equal(reading(memory, quiet.contexts[0]!)["processes"], undefined, "nothing alive, no field")
})

test("the pace names the walls: a generation that ended at the reasoning wall is counted with the hidden time it cost", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  // a wall, a call to no tool (rejected), a productive call, the words: the pace counts the one productive cycle
  const model = new ScriptedModel([{ items: [], finishReason: "limit", limit: REASONING_WALL_REASON }, ScriptedModel.call("nothing", {}), ScriptedModel.call("store", { value: 1 }), ScriptedModel.say("done")])
  let now = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, clock: () => now += 1_000, deadlineAt: 600_000, returnReserveMs: 15_000 })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(8)
  assert.equal(model.contexts.length, 4)
  const words = observation(model.contexts[3]!)!.content.map(part => part.kind === "text" ? part.text : "").join("\n")
  assert.match(words, /\*\*Pace\.\*\* A generation with its tools costs [0-9.]+ s on median, [0-9.]+ s at most, over 1 so far; 1 generation ended at the reasoning wall, not counted in the pace \([0-9.]+ s of hidden reasoning discarded\); about/, `the wall is a fact of the pace: ${words}`)
})

test("the closing stretch: when fewer than four generations fit before the reserve the gauge says so", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const model = new ScriptedModel([ScriptedModel.call("store", { value: 1 }), ScriptedModel.call("store", { value: 2 }), ScriptedModel.say("done")])
  let now = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model, clock: () => now += 1_000, deadlineAt: 23_000, returnReserveMs: 0 })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(6)
  const words = (context: Context) => observation(context)!.content.map(part => part.kind === "text" ? part.text : "").join("\n")
  assert.doesNotMatch(words(model.contexts[0]!), /closing stretch/, "no pace yet, no stretch")
  // the clock is read at the start, at the door of each cycle, at each admission, at each generation's end and by
  // each tool: a cycle costs 3 s from its admission to the next door and the reserve holds one generation's model
  // time, 1 s; the second admission at 7 s has 16 s, so five fit; the third at 11 s has 12 s, three fit
  assert.match(words(model.contexts[1]!), /; about 5 more fit before the reserve\./)
  assert.match(words(model.contexts[2]!), /; about 3 more fit before the reserve, the closing stretch\./)
})

test("a wait never outlives the run's return: a tool that waits sees the remaining clock less the measured reserve", async () => {
  const memory = volatileMemory()
  let seen: number | undefined
  const probe: Tool = { definition: { name: "probe", description: "probe", parameters: { type: "object" } }, execute: async (held, invocation) => { seen = invocation.remainingMs; return appendValue(held, { probed: true }) } }
  const root = descriptor(memory, "root", [toolDefinitionAddress(memory, probe.definition)])
  const model = new ScriptedModel([ScriptedModel.call("probe", {}), ScriptedModel.say("done")])
  let now = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, tools: [probe], model: () => model, clock: () => now += 1_000, deadlineAt: 10_000, returnReserveMs: 500 })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(4)
  // the tool reads the clock at 5 s: 5 s remain, less the reserve of 0.5 s and the generation's model time of 1 s
  assert.equal(seen, 3_500)
  assert.equal(machine.status, "terminal")
})
