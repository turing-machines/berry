import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { contextContent, type Context, type Generation } from "../model.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent, type InputOptions } from "../processor/record.ts"
import { standingReturn } from "../processor/execution.ts"
import { isObservation } from "../processor/compile.ts"
import { maintenanceReturn } from "../processor/compaction.ts"
import { Conversation } from "../server/conversation.ts"

const options = { resultBytes: 8192 }
const text = (value: string) => [{ kind: "text" as const, text: value }]
const background = { origin: { via: "sensor:entrance", from: "detector" }, wake: false } as const
const yielded: Generation = { items: text("Waiting"), finishReason: "yield" }
const descriptor = (memory: Memory, name = "root", tools: readonly Address[] = [], wait = false): Address => {
  const system = memory.append(Buffer.from(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" }, ...(wait ? { wait: true } : {}) }, edges.findIndex(edge => edge.equals(system))), edges)
}
const fixture = () => {
  const memory = volatileMemory()
  const root = descriptor(memory)
  const processor = new Processor(memory, options)
  const argument = appendValue(memory, {})
  return { memory, root, processor, argument, origin: processor.origin(root, argument) }
}
const until = async (predicate: () => boolean) => {
  for (let n = 0; n < 300; n++) { if (predicate()) return; await tick() }
  throw new Error("perception condition timed out")
}

test("background delivery preserves ready, yielded, returned and pending-tool states across reconstruction", () => {
  const { memory, processor, origin } = fixture()
  const cases = [
    { head: origin, expected: "ready" },
    { head: processor.step(processor.state(origin), yielded), expected: "waiting" },
    { head: processor.step(processor.state(origin), ScriptedModel.say("Done")), expected: "terminal" },
    { head: processor.step(processor.state(origin), ScriptedModel.call("store", { value: 1 })), expected: "waiting" },
  ]
  for (const { head, expected } of cases) {
    const before = processor.execution(head)
    const delivered = processor.input(head, text("Person detected"), background)
    assert.equal(processor.status(delivered), expected)
    assert.equal(processor.execution(delivered).awaitingInput, before.awaitingInput)
    assert.equal(processor.execution(delivered).tools.length, before.tools.length)
    const restoredMemory = volatileMemory()
    const restoredHead = importBundle(restoredMemory, exportBundle(memory, delivered))
    const restored = new Processor(restoredMemory, options)
    assert.equal(restored.status(restoredHead), expected)
    assert.equal(restored.execution(restoredHead).awaitingInput, before.awaitingInput)
    assert.deepEqual(restored.compile(restoredHead), processor.compile(delivered))
    if (expected === "terminal") assert.deepEqual(standingReturn(memory, delivered), standingReturn(memory, head))
  }
})

test("background input retains a routine wait, activating input releases it and later background cannot undo activation", () => {
  const memory = volatileMemory()
  const worker = descriptor(memory, "worker", [], true)
  const root = descriptor(memory, "root", [worker])
  const processor = new Processor(memory, options)
  const origin = processor.origin(root, appendValue(memory, {}))
  const waiting = processor.step(processor.state(origin), ScriptedModel.call("worker", {}))
  assert.equal(processor.status(waiting), "waiting")
  const silent = processor.input(waiting, text("Background"), background)
  assert.equal(processor.status(silent), "waiting")
  const active = processor.input(silent, text("Please continue"), { origin: { via: "operator" } })
  const later = processor.input(active, text("More background"), background)
  assert.equal(new Processor(memory, options).status(later), "ready")
  assert.equal(processor.execution(later).children.length, 1, "delivery never settles the pending routine")
})

for (const finishReason of ["stop", "yield"] as const) for (const wake of [true, false]) {
  test(`${wake ? "activating" : "background"} arrival during ${finishReason} preserves the decision boundary`, () => {
    const { memory, processor, origin } = fixture()
    const snapshot = processor.observation(origin, appendValue(memory, { utc: "2026-09-16T12:00:00Z" }))
    const state = processor.state(snapshot)
    const delivery = processor.input(snapshot, text("Later evidence"), { origin: background.origin, ...(wake ? {} : { wake: false }) })
    const head = processor.step(state, { items: text("Earlier decision"), finishReason }, delivery)
    assert.equal(processor.status(head), wake ? "ready" : finishReason === "stop" ? "terminal" : "waiting")
    const messages = processor.compile(head).messages
    const position = (word: string) => messages.findIndex(message => message.content.some(part => part.kind === "text" && part.text === word))
    assert.ok(position("Earlier decision") >= 0)
    assert.ok(position("Later evidence") > position("Earlier decision"), "late evidence cannot precede the decision that did not see it")
    assert.equal(new Processor(memory, options).status(head), processor.status(head))
  })
}

test("sourced input retains exact content, structured attribution and occurrence identity without granting origin references", () => {
  const { memory, processor, origin } = fixture()
  const secret = appendValue(memory, { private: true })
  const metadata = { ...background, origin: { via: "mcp:fixture", from: `sha256:${secret}` } }
  const first = processor.input(origin, text("same content"), metadata)
  const second = processor.input(first, text("same content"), metadata)
  const a = readEvent(memory, first), b = readEvent(memory, second)
  assert.ok(a.kind === "input" && b.kind === "input")
  assert.notEqual(first.toString(), second.toString())
  assert.ok(a.contentAddress!.equals(b.contentAddress!))
  const context = processor.compile(second)
  assert.equal(context.addresses.includes(secret.toString()), false)
  const input = context.messages.find(message => message.event === `sha256:${first}`)!
  assert.deepEqual(input.origin, metadata.origin)
  assert.equal(input.wake, false)
  assert.equal(isObservation(input), false)
  assert.deepEqual(input.content, text("same content"))
  const presented = contextContent(input)
  assert.match(JSON.stringify(presented), /Input origin.*mcp:fixture/)
  assert.match(JSON.stringify(presented), /Background input/)
  const view = new Conversation({ head: second, read: address => memory.get(address) }).page()
  assert.deepEqual(view.messages.at(-1)!.origin, metadata.origin)
  assert.deepEqual(view.messages.at(-1)!.content, text("same content"), "presentation metadata never changes the source content")
})

test("input metadata is validated without accepting claimed authorship or executable origin fields", () => {
  const { processor, origin } = fixture()
  for (const invalid of [
    { wake: true }, { wake: "false" }, { origin: null }, { origin: { via: "" } },
    { origin: { via: "mail", from: 5 } }, { origin: { via: "mail", authority: "owner" } }, { source: "owner" },
  ]) assert.throws(() => processor.input(origin, text("payload"), invalid as unknown as InputOptions), /input/)
})

test("background evidence cannot turn a maintenance completion into a fresh task", () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const processor = new Processor(memory, options)
  const origin = processor.origin(root, appendValue(memory, {}))
  const requested = processor.invoke(origin, compact, appendValue(memory, {}))
  const child = processor.execution(requested).children[0]!
  const answered = processor.step(processor.state(requested), ScriptedModel.say("Answer already given"))
  const answer = readEvent(memory, answered)
  assert.ok(answer.kind === "return")
  const arrived = processor.input(answered, text("Background after answer"), background)
  const summary = processor.step(processor.state(child.head), ScriptedModel.say("Summary"))
  const joined = processor.join(processor.select(arrived, summary), summary)
  assert.ok(maintenanceReturn(memory, joined, [compact])?.equals(answer.value))
  const active = processor.input(joined, text("New task"))
  assert.equal(maintenanceReturn(memory, active, [compact]), undefined)
})

test("World retains background evidence while idle and a later addressed input resumes with that evidence", async t => {
  const { memory, root, argument } = fixture()
  const received: Context[] = []
  const heads = new VolatileHead()
  const machine = new Machine({ memory, heads, ...options, model: () => ({ generate: async context => {
    received.push(context)
    return ScriptedModel.say("Done")
  } }) })
  await machine.start(exportBundle(memory, root), argument)
  const world = new World(machine, { maxSteps: 10 })
  t.after(() => world.shutdown())
  await world.input(text("Initial request"))
  const original = machine.head
  await world.accept(text("Motion event"), background)
  await tick()
  assert.equal(received.length, 1)
  assert.equal(world.status, "terminal")
  assert.equal(world.busy, false)
  assert.ok(!machine.head.equals(original))
  assert.equal(world.quiesce(), true, "background publication does not create runnable work")
  world.release()

  const restored = new Machine({ memory, heads, ...options, model: () => ({ generate: async context => {
    received.push(context)
    return ScriptedModel.say("Restored answer")
  } }) })
  await restored.start()
  assert.equal((await restored.run(10)).steps, 0)
  const restoredWorld = new World(restored, { maxSteps: 10 })
  t.after(() => restoredWorld.shutdown())
  await restoredWorld.acceptTo(restored.registers.sessid, text("What happened?"), { origin: { via: "messenger:test", from: "owner" } })
  await restoredWorld.resume()
  assert.equal(received.length, 2)
  assert.match(JSON.stringify(received[1]), /Motion event/)
  assert.deepEqual(received[1]!.messages.find(message => message.wake === false)?.origin, background.origin)
})

test("a yielded executor ignores background arrival until an activating arrival, without losing the evidence", { timeout: 5000 }, async t => {
  const { memory, root, argument } = fixture()
  const received: Context[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => ({ generate: async context => {
    received.push(context)
    return received.length === 1 ? yielded : ScriptedModel.say("Finished")
  } }) })
  await machine.start(exportBundle(memory, root), argument)
  const world = new World(machine, { maxSteps: 10 })
  t.after(() => world.shutdown())
  const run = world.resume()
  await until(() => world.status === "waiting")
  await world.acceptTo(machine.registers.sessid, text("Ambient message"), background)
  await tick(); await tick()
  assert.equal(received.length, 1)
  assert.equal(world.status, "waiting")
  await world.acceptTo(machine.registers.sessid, text("Addressed message"), { origin: { via: "messenger:test" } })
  await run
  assert.equal(received.length, 2)
  assert.match(JSON.stringify(received[1]), /Ambient message/)
})

test("a closed independent computation refuses background delivery without reviving or advancing it", async t => {
  const { memory, root, argument } = fixture()
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: () => new ScriptedModel([ScriptedModel.say("Done")]) })
  await machine.start(exportBundle(memory, root), argument)
  const world = new World(machine, { maxSteps: 10 })
  t.after(() => world.shutdown())
  await world.resume()
  const session = await world.launch(root, argument)
  await world.resume()
  const before = machine.head
  assert.equal(world.execution(session)?.status, "terminal")
  await assert.rejects(world.acceptTo(session, text("Late event"), background), /closed/)
  assert.ok(machine.head.equals(before))
})
