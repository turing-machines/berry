import { systemOf } from "../scripts/eval-value.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import type { Context, Generation, Model } from "../model.ts"
import { isObservation } from "../processor/compile.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { resultMessages, pendingCalls, presentedResult } from "../scripts/eval-value.ts"
import { World } from "../world/world.ts"
import { Conversation } from "../server/conversation.ts"
import { isReply } from "../server/wire.ts"

const options = { resultBytes: 10_000 }
const stop: Generation = { items: [], finishReason: "stop" }
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const calls = (context: Context) => context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : [])
const tick = async () => { await setImmediate(); await setImmediate() }

test("routine receipts allow new calls, independent work and per-arrival resumption", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [worker])
  const gates = [deferred<Generation>(), deferred<Generation>()]
  const contexts: Context[] = []
  let started = 0
  const model: Model = { generate: async context => {
    assert.doesNotThrow(() => responsesInput(context))
    if (systemOf(context) === "worker") return gates[started++]!.promise
    contexts.push(context)
    const requests = calls(context)
    if (requests.length < 2) return ScriptedModel.call("worker", { same: true })
    if (!requests.some(call => call.tool === "store")) return ScriptedModel.call("store", { value: "independent" })
    return pendingCalls(context).length > 0 ? stop : ScriptedModel.say("all done")
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const running = machine.run(20)
  await tick()
  assert.equal(started, 2)
  assert.equal(machine.status, "waiting")
  assert.equal(contexts.length, 4, "launch again, store, then stop without waiting for either child")
  assert.equal(resultMessages(machine.compile()).length, 1, "independent store has completed")
  const before = contexts.length
  await tick()
  assert.equal(contexts.length, before, "stop must not poll the model")
  gates[1]!.resolve(ScriptedModel.say("second"))
  await tick()
  assert.equal(contexts.length, before + 1, "a single completion wakes the parent")
  assert.equal(pendingCalls(contexts.at(-1)!).length, 1)
  gates[0]!.resolve(ScriptedModel.say("first"))
  await running
  assert.equal(machine.status, "terminal")
  const final = machine.compile()
  const requests = calls(final).filter(call => call.tool === "worker")
  assert.notEqual(requests[0]!.id, requests[1]!.id, "identical arguments do not merge invocations")
  const completed = resultMessages(final).filter(message => message.role === "user")
  assert.deepEqual(completed.map(message => message.call), [requests[1]!.id, requests[0]!.id])
  assert.deepEqual(completed.map(message => presentedResult(message).content), ["second", "first"])
  for (const call of requests) {
    const receipts = final.messages.filter(message => message.role === "tool" && message.call === call.id)
    assert.equal(receipts.length, 1)
    const receipt = JSON.parse((receipts[0]!.content[0] as { text: string }).text)
    assert.equal(receipt.invocation, call.id)
    assert.equal(receipt.status, "running")
    assert.match(receipt.message, /delivery is automatic/)
  }
  const cold = volatileMemory()
  const head = importBundle(cold, machine.export())
  assert.deepEqual(new Processor(cold, options).compile(head), final)
})

for (const response of ["stop", "tool"] as const) test(`world input and child completion during a generation are delivered together after its ${response}`, { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [worker])
  const child = deferred<Generation>()
  const parent = deferred<Generation>()
  const generating = deferred<void>()
  const contexts: Context[] = []
  const signals: AbortSignal[] = []
  const model: Model = { generate: async (context, signal) => {
    signals.push(signal!)
    assert.doesNotThrow(() => responsesInput(context))
    if (systemOf(context) === "worker") return child.promise
    contexts.push(context)
    if (contexts.length === 1) return ScriptedModel.call("worker", {})
    if (contexts.length === 2) { generating.resolve(); return parent.promise }
    assert.ok(JSON.stringify(context.messages).includes("new operator input"))
    assert.ok(JSON.stringify(context.messages).includes("second operator input"))
    assert.equal(resultMessages(context).filter(message => message.role === "user").length, 1)
    return ScriptedModel.say("consumed both")
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 12 })
  const running = world.resume()
  await generating.promise
  const input = world.input([{ kind: "text", text: "new operator input" }])
  child.resolve(ScriptedModel.say("child done"))
  await tick()
  assert.equal(resultMessages(machine.compile()).length, 1, "result is committed while the parent generates")
  const second = world.input([{ kind: "text", text: "second operator input" }])
  assert.ok(signals.every(signal => !signal.aborted), "input does not cancel any executor")
  assert.equal(contexts.length, 2, "arrivals must not start a concurrent parent generation")
  parent.resolve(response === "stop" ? ScriptedModel.say("outdated stop") : ScriptedModel.call("store", { value: "independent" }))
  await Promise.all([running, input, second])
  assert.equal(contexts.length, 3)
  const delivered = contexts[2]!.messages.filter(message => !isObservation(message))
  if (response === "stop") {
    assert.deepEqual(delivered.slice(-4).map(message => message.role), ["assistant", "user", "user", "user"])
    assert.equal((delivered.at(-4)!.content[0] as { text: string }).text, "outdated stop")
    const conversation = new Conversation(world).page()
    assert.deepEqual(conversation.messages.filter(isReply).map(message => message.content), [
      [{ kind: "text", text: "outdated stop" }], [{ kind: "text", text: "consumed both" }],
    ], "new input must not hide the preceding answer the model already sees")
    const answer = conversation.messages.find(message => message.content.some(part => part.kind === "text" && part.text === "outdated stop"))!
    assert.deepEqual(new Conversation(world).page(world.head, [], { since: Address.parse(answer.id) }).messages.filter(isReply), conversation.messages.filter(isReply), "incremental reads retain the same reply boundary")
  } else {
    assert.deepEqual(delivered.slice(-5).map(message => message.role), ["assistant", "tool", "user", "user", "user"])
  }
  assert.equal((delivered.at(-3)!.content[0] as { text: string }).text, "new operator input")
  assert.ok("source" in delivered.at(-2)! && delivered.at(-2)!.role === "user")
  assert.equal((delivered.at(-1)!.content[0] as { text: string }).text, "second operator input")
  const sample = contexts[2]!.messages.find(isObservation)!.content[0]!
  assert.ok(sample.kind === "text" && sample.text.includes("No child invocation of this computation is running"), "no open child, no snapshot of open children")
  assert.equal(machine.status, "terminal")
  assert.equal(machine.compile().messages.at(-1)?.content[0]?.kind, "text")
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "input").length, 2)
  const cold = volatileMemory()
  const restored = importBundle(cold, machine.export())
  assert.deepEqual(new Processor(cold, options).compile(restored), machine.compile())
  await world.shutdown()
})

test("snapshot admission cannot use references from intervening input or overtake another decision", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const snapshot = processor.state(origin)
  const artifact = appendValue(memory, { secret: 42 })
  const current = processor.input(origin, [{ kind: "data", address: artifact, mediaType: "application/json" }])
  const rejected = processor.step(snapshot, ScriptedModel.call("load", { from: reference(artifact) }), current)
  assert.equal(readEvent(memory, rejected).kind, "rejection")
  assert.ok(processor.compile(rejected).addresses.includes(artifact.toString()))
  const stopped = processor.step(snapshot, stop, current)
  assert.equal(readEvent(memory, stopped).kind, "output")
  assert.equal(processor.status(stopped), "ready")
  assert.throws(() => processor.step(snapshot, stop, stopped), /overtake another decision/)
  assert.equal(readEvent(memory, processor.step(processor.state(stopped), stop)).kind, "rejection", "an empty stop on the idle line is a lapse, not an end")
  assert.equal(processor.status(processor.step(processor.state(stopped), ScriptedModel.say("done"))), "terminal")
})

test("child progress does not wake a stopped parent, but operator input does", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [worker])
  const origin = processor.origin(root, appendValue(memory, {}))
  const launched = processor.step(processor.state(origin), ScriptedModel.call("worker", {}))
  const child = processor.state(launched).children[0]!.head
  const stopped = processor.step(processor.state(launched), stop)
  const working = processor.step(processor.state(child), { items: [{ kind: "text", text: "working" }, { kind: "call", tool: "store", arguments: { value: "working" } }], finishReason: "tool" })
  const held = processor.state(working)
  const progress = held.status === "waiting" ? processor.result(working, held.tools[0]!.request, held.tools[0]!.slot, appendValue(memory, { ok: true })) : working
  const selected = processor.select(stopped, progress)
  assert.equal(processor.status(selected), "waiting")
  assert.equal(new Processor(memory, options).status(selected), "waiting")
  const input = processor.input(selected, [{ kind: "text", text: "new work" }])
  assert.equal(processor.status(input), "ready")
  assert.equal(processor.state(input).children.length, 1)
  const finished = processor.step(processor.state(progress), ScriptedModel.say("done"))
  const joined = processor.join(processor.select(selected, finished), finished)
  assert.equal(processor.status(joined), "ready")
})

test("the return stands: a return at the frame's last admitted generation stays its result while its open children land, and the join takes it", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const leaf = descriptor(memory, "leaf")
  const worker = descriptor(memory, "worker", [leaf])
  const root = descriptor(memory, "root", [worker])
  const origin = processor.origin(root, appendValue(memory, {}))
  const launched = processor.step(processor.state(origin), ScriptedModel.call("worker", {}))
  const frame = processor.state(launched).children[0]!.head
  const called = processor.step(processor.state(frame), ScriptedModel.call("leaf", {}))
  const grandchild = processor.state(called).children[0]!.head
  const last = processor.observation(called, appendValue(memory, { computation: { lastGeneration: true } }))
  const admitted = processor.state(last)
  assert.ok(admitted.status === "ready" && admitted.compiled.lastGeneration && admitted.compiled.context.toolChoice === "none" && admitted.compiled.context.tools.length > 0, "the return cycle keeps the prefix: the last admitted generation declares its tools and accepts no call")
  assert.match(admitted.status === "ready" ? admitted.compiled.context.messages.at(-1)!.content[0]!.kind === "text" ? (admitted.compiled.context.messages.at(-1)!.content[0] as { text: string }).text : "" : "", /This is the last generation admitted to this invocation: no call is accepted, the words that end this turn are its return/)
  const returned = processor.step(processor.state(last), ScriptedModel.say("the note"))
  assert.equal(readEvent(memory, returned).kind, "return")
  assert.equal(processor.status(returned), "waiting", "the return stands while the child is open")
  const leafDone = processor.step(processor.state(grandchild), ScriptedModel.say("leaf done"))
  const joined = processor.join(processor.select(returned, leafDone), leafDone)
  assert.equal(readEvent(memory, joined).kind, "result")
  assert.equal(processor.status(joined), "terminal", "the child's result lands after the return without waking the frame")
  assert.equal(new Processor(memory, options).status(joined), "terminal", "a fresh fold reads the same law from the record")
  const caller = processor.join(processor.select(launched, joined), joined)
  const projected = processor.compile(caller).messages.at(-1)
  assert.ok(projected?.role === "user" && projected.content[0]?.kind === "text")
  const evidence = JSON.parse(projected.content[0].text) as { status: string; result: { content: string } }
  assert.equal(evidence.status, "completed")
  assert.equal(evidence.result.content, "the note", "the parent receives the standing return, not a failure")
  const empty = processor.step(processor.state(processor.observation(processor.step(processor.state(processor.state(origin).registers.head), ScriptedModel.call("worker", {})), appendValue(memory, {}))), stop)
  assert.equal(readEvent(memory, empty).kind, "return", "without the last-generation word an empty turn with an open child is the wait gesture")
})

test("mixed native batches defer completion messages until connected tools resolve", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const worker = descriptor(memory, "worker")
  const host = deferred<Address>()
  const tool: Tool = { definition: { name: "host", description: "host", parameters: { type: "object" } }, execute: async () => host.promise }
  const root = descriptor(memory, "root", [worker, toolDefinitionAddress(memory, tool.definition)])
  const contexts: Context[] = []
  const model: Model = { generate: async context => {
    assert.doesNotThrow(() => responsesInput(context))
    if (systemOf(context) === "worker") return ScriptedModel.say("child done")
    contexts.push(context)
    if (contexts.length === 1) return ScriptedModel.bundle({ tool: "worker", args: {} }, { tool: "host", args: {} })
    return ScriptedModel.say("done")
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, tools: [tool], model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const running = machine.run(10)
  await tick()
  await machine.input([{ kind: "text", text: "operator" }])
  assert.equal(contexts.length, 1, "connected tool still needs its native result")
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "result").length, 1)
  host.resolve(appendValue(memory, "host done"))
  await running
  const context = contexts[1]!
  assert.deepEqual(context.messages.filter(message => !isObservation(message)).map(message => message.role), ["user", "assistant", "tool", "tool", "user", "user"])
  assert.equal(resultMessages(context).filter(message => message.role === "user").length, 1)
})

test("host shutdown drains open generations and cold restart resumes only unresolved children", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [worker])
  const parentStarted = deferred<void>()
  let drained = 0
  const hold = (signal: AbortSignal) => new Promise<Generation>((_resolve, reject) => {
    signal.addEventListener("abort", () => { drained += 1; reject(signal.reason) }, { once: true })
  })
  const model: Model = { generate: async (context, signal) => {
    if (systemOf(context) === "worker") return context.argument?.text.includes('"id":1') ? ScriptedModel.say("first") : hold(signal!)
    if (calls(context).length === 0) return ScriptedModel.bundle({ tool: "worker", args: { id: 1 } }, { tool: "worker", args: { id: 2 } })
    if (resultMessages(context).length === 0) return stop
    parentStarted.resolve()
    return hold(signal!)
  } }
  const stored = new VolatileHead()
  const machine = new Machine({ memory, heads: stored, ...options, model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 20 })
  const running = world.resume()
  assert.equal(world.resume(), running, "resume shares the active run instead of queuing another")
  const rejected = assert.rejects(running, /machine shutdown/)
  await parentStarted.promise
  await world.shutdown()
  await rejected
  assert.equal(drained, 2)
  const before = new Processor(memory, options).compile(stored.read()!)
  assert.equal(resultMessages(before).length, 1)
  const cold = volatileMemory()
  const head = importBundle(cold, exportBundle(memory, stored.read()!))
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  let resumedChildren = 0
  const resumed = new Machine({ memory: cold, heads, ...options, model: () => ({ generate: async context => {
    assert.doesNotThrow(() => responsesInput(context))
    if (systemOf(context) === "worker") { resumedChildren += 1; return ScriptedModel.say("second") }
    assert.equal(calls(context).length, 2)
    return pendingCalls(context).length > 0 ? stop : ScriptedModel.say("done")
  } }) })
  await resumed.start()
  await resumed.run(10)
  assert.equal(resumedChildren, 1)
  assert.deepEqual(calls(resumed.compile()), calls(before))
  assert.equal(resumed.compile().messages.filter(message => message.role === "tool").length, 2)
  assert.equal(resultMessages(resumed.compile()).length, 2)
})

test("an interrupt immediately after resume cancels admission without leaving a queued run", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const model = new ScriptedModel([ScriptedModel.say("done")])
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => model })
  await machine.start(exportBundle(memory, descriptor(memory, "root")), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 4 })
  const running = world.resume()
  const rejected = assert.rejects(running, /interrupted/)
  assert.equal(await world.interrupt(), true)
  await rejected
  assert.equal(model.contexts.length, 0)
  assert.equal(world.busy, false)
  await world.resume()
  assert.equal(model.contexts.length, 0, "an explicit stop survives another scheduler run")
  await world.accept([{ kind: "text", text: "Continue" }])
  await world.resume()
  assert.equal(model.contexts.length, 1)
  await world.shutdown()
})
