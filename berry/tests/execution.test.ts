import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { volatileMemory, VolatileStorage } from "../adapters/storage/volatile-storage.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { AssistantSessions } from "../composition/assistant-sessions.ts"
import { RETURN_VIA } from "../processor/invocation.ts"
import { IndependentExecution, executeIndependent, type ExecutionWorld } from "../composition/execution.ts"
import { VoiceCalls } from "../composition/voice-calls.ts"
import { Machine } from "../machine.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData, type ContextPolicy } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent } from "../processor/record.ts"
import { World } from "../world/world.ts"

const fixture = async (t: test.TestContext) => {
  const memory = volatileMemory()
  const routine = (name: string, body = name, policy: ContextPolicy = {}) => {
    const system = memory.append(Buffer.from(body), [])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" }, ...policy }, 0), [system])
  }
  const root = routine("conversation")
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000,
    model: () => ({ generate: async () => ({ items: [], finishReason: "yield" }) }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  t.after(() => world.shutdown())
  return { memory, routine, root, machine, world }
}

test("execution keeps its JSON argument and reads structured returns without a model-specific subclass", async t => {
  const f = await fixture(t)
  const target = f.routine("transform")
  const identity = await f.world.launch(target, appendValue(f.memory, { input: ["input", 3] }))
  const execution = new IndependentExecution(f.memory, () => f.world, identity)
  assert.deepEqual(execution.argument(), { input: ["input", 3] })
  const data = appendValue(f.memory, { count: 3 })
  const value = appendContent(f.memory, [{ kind: "data", address: data, mediaType: "application/json" }])
  const ended = execution.ended(1000)
  await f.world.finish(identity, value)
  await ended
  assert.deepEqual(execution.ending(), { value, data: { count: 3 } })
  assert.equal(new IndependentExecution(f.memory, () => f.world, identity).ending()?.value.toString(), value.toString(), "a new handle reads the same graph result")
})

test("bounded host invocation refuses an invalid wait before launch and cancels a launched execution on abort", async t => {
  const f = await fixture(t)
  const target = f.routine("transform")
  for (const bound of [0, -1, NaN, Infinity, 2 ** 31]) await assert.rejects(executeIndependent(f.memory, f.world, target, {}, bound), /timer bound/)
  const cancelled = AbortSignal.abort(new Error("already stopped"))
  await assert.rejects(executeIndependent(f.memory, f.world, target, {}, 1000, cancelled), /already stopped/)
  assert.equal(f.world.sessions({ ended: true }).length, 1)
  const controller = new AbortController()
  const pending = executeIndependent(f.memory, f.world, target, {}, 1000, controller.signal)
  const rejected = assert.rejects(pending, /stop caller/)
  for (let n = 0; f.world.sessions({ ended: true }).length === 1 && n < 100; n++) await tick()
  controller.abort(new Error("stop caller"))
  await rejected
  for (let n = 0; f.world.sessions({ ended: true })[1]?.status !== "terminal" && n < 100; n++) await tick()
  assert.equal(f.world.sessions({ ended: true })[1]?.status, "terminal")
})

test("execution wait closes a synchronously notified subscription and observes abort during subscription", async t => {
  const f = await fixture(t)
  const identity = f.world.sessions({ ended: true })[0]!.sessid
  let terminal = false, removed = 0
  const port = { execution: () => ({ status: terminal ? "terminal" : "waiting" }),
    subscribe: (notify: () => void) => { terminal = true; notify(); return () => { removed++ } } } as unknown as ExecutionWorld
  await new IndependentExecution(f.memory, () => port, identity).ended(1000)
  assert.equal(removed, 1)
  terminal = false
  const controller = new AbortController()
  port.subscribe = () => { controller.abort(new Error("stopped during subscribe")); return () => { removed++ } }
  await assert.rejects(new IndependentExecution(f.memory, () => port, identity).ended(1000, controller.signal), /stopped during subscribe/)
  assert.equal(removed, 2)
})

test("routine names and model protocols confer neither assistant roles nor media ownership", async t => {
  const f = await fixture(t)
  const voice = f.routine("voice"), summary = f.routine("voice-summary")
  const assistant = new AssistantSessions(f.memory, () => f.world, { chat: f.root, voice, summaries: [summary] })
  const foreignVoice = f.routine("voice", "A library routine unrelated to the assistant")
  const foreignSummary = f.routine("voice-summary", "A library report")
  const classifier = f.routine("judge", "Classify input", { session: true, model: { class: "classifier", role: "classifier" }, questions: { ok: { type: "noul", instructions: "Is it correct?" } } })
  for (const target of [foreignVoice, foreignSummary, classifier]) assert.equal(assistant.hidden(target), false)
  const identity = await f.world.launch(classifier, appendValue(f.memory, {}))
  assert.ok(f.world.sessionsView().some(session => session.sessid.equals(identity)), "Machine does not hide a classifier by protocol")
  assert.equal(assistant.isTask(identity), false, "an unknown routine is not the assistant's task")
  assert.equal(assistant.isCallRoutine(foreignVoice), false)
  const media = new VoiceCalls(f.memory, f.world, voice)
  assert.equal(media.select(foreignVoice, f.machine.registers), undefined, "an equal name cannot reserve another routine for media")
})

test("assistant bindings survive source updates without reinterpreting equal names", async t => {
  const f = await fixture(t)
  const task = f.routine("research", "research", { session: true }), summary = f.routine("report")
  const old = new AssistantSessions(f.memory, () => f.world, { chat: f.root, task, summaries: [summary] })
  await old.retain()
  const identity = await f.world.launch(task, appendValue(f.memory, { request: "Research this" }))
  await f.world.finish(identity, appendContent(f.memory, [{ kind: "text", text: "The result" }]))
  const changed = new AssistantSessions(f.memory, () => f.world, { chat: f.root, task: f.routine("research", "Revised instructions"), summaries: [] })
  assert.equal(changed.hidden(summary), true)
  assert.equal(changed.isTask(identity), true)
  assert.equal(changed.hidden(f.routine("report", "Unrelated library report")), false)
  const publications = f.world.trace().events.filter(entry => entry.event.kind === "input" && entry.event.origin?.via === RETURN_VIA)
  assert.equal(publications.length, 1)
})

test("return delivery belongs to Machine and survives replacement of assistant presentation", async t => {
  const f = await fixture(t)
  const task = f.routine("research", "research", { session: true })
  const assistant = new AssistantSessions(f.memory, () => f.world, { chat: f.root, task, summaries: [] })
  const identity = await f.world.launch(task, appendValue(f.memory, {}))
  await f.world.finish(identity, appendContent(f.memory, [{ kind: "text", text: "Done" }]))
  await assistant.retain()
  await tick()
  assert.equal(f.world.trace().events.filter(entry => entry.event.kind === "input" && entry.event.origin?.via === RETURN_VIA).length, 1)
  await assistant.retain()
  assert.equal(f.world.trace().events.filter(entry => entry.event.kind === "input" && entry.event.origin?.via === RETURN_VIA).length, 1)
})

test("ended sessions cost nothing per listing, lookup or launch as the record grows", async t => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), trace => { if (trace.kind === "memory.get") reads++ })
  const routine = (name: string) => memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), [memory.append(Buffer.from(name), [])])
  const root = routine("conversation"), check = routine("check")
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000,
    model: target => ({ generate: async () => target.equals(check) ? ScriptedModel.say("done") : { items: [], finishReason: "yield" as const } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  t.after(() => world.shutdown())
  const launch = async () => {
    const identity = await world.launch(check, appendValue(memory, {}))
    await new IndependentExecution(memory, () => world, identity).ended(5000)
    return identity
  }
  const measure = async () => {
    for (let n = 0; n < 60; n++) await launch()
    const probe = await launch()
    world.sessions()
    reads = 0; world.sessions(); const listing = reads
    reads = 0; world.execution(probe); const lookup = reads
    reads = 0; await launch(); const launched = reads
    return { listing, lookup, launched }
  }
  const small = await measure(), large = await measure()
  // Reads are the observation cost: an ended line's status is a function of its head and is not reread.
  assert.ok(large.listing <= small.listing + 4, `listing reads grew from ${small.listing} to ${large.listing}`)
  assert.ok(large.lookup <= small.lookup + 4, `lookup reads grew from ${small.lookup} to ${large.lookup}`)
  assert.ok(large.launched <= small.launched + 16, `launch reads grew from ${small.launched} to ${large.launched}`)
})

test("the published head is read while the next one is made durable, and nothing is replayed", async t => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), trace => { if (trace.kind === "memory.get") reads++ })
  const routine = (name: string) => memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), [memory.append(Buffer.from(name), [])])
  const root = routine("conversation"), check = routine("check")
  // A selection holds at its durable write, as a disk's fsync holds it, while readers go on reading the machine.
  const stored = new VolatileHead()
  let gate: Promise<void> | undefined, entered: (() => void) | undefined
  const heads = { read: () => stored.read(), compareExchange: async (before: Address | undefined, after: Address) => { entered?.(); await gate; return stored.compareExchange(before, after) } }
  const machine = new Machine({ memory, heads, resultBytes: 16000,
    model: target => ({ generate: async () => target.equals(check) ? ScriptedModel.say("done") : { items: [], finishReason: "yield" as const } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  t.after(() => world.shutdown())
  for (let n = 0; n < 300; n++) await world.publish("host:grow", () => ({ value: appendValue(memory, { id: "grow", n }) }))
  let release!: () => void
  gate = new Promise(resolve => { release = resolve })
  const reached = new Promise<void>(resolve => { entered = resolve })
  // A launch folds the new root head, its session selected, before that head is durable.
  const launched = world.launch(check, appendValue(memory, {}))
  await reached
  reads = 0
  const published = world.execution()!.registers.head
  const listed = world.sessions().length
  const cost = reads
  entered = undefined; gate = undefined; release()
  const identity = await launched
  await new IndependentExecution(memory, () => world, identity).ended(5000)
  assert.equal(listed, 1, "the published head does not yet hold the launch")
  assert.ok(!published.equals(world.head))
  assert.ok(cost < 12, `reading the published head cost ${cost} reads of a line of more than 300 events`)
})

test("a listing of sessions rereads no view whose head is unchanged", async t => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), trace => { if (trace.kind === "memory.get") reads++ })
  const routine = (name: string) => memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), [memory.append(Buffer.from(name), [])])
  const root = routine("conversation"), check = routine("check")
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000,
    model: target => ({ generate: async () => target.equals(check) ? ScriptedModel.say("done") : { items: [], finishReason: "yield" as const } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  t.after(() => world.shutdown())
  for (let n = 0; n < 20; n++) {
    const identity = await world.launch(check, appendValue(memory, { request: `Check item ${n}` }))
    await new IndependentExecution(memory, () => world, identity).ended(5000)
  }
  reads = 0
  const first = world.sessionsView({ ended: true })
  const read = reads
  reads = 0
  const again = world.sessionsView({ ended: true })
  const reread = reads
  assert.deepEqual(again, first)
  assert.equal(first.length, 21)
  assert.ok(reread <= first.length * 3, `an unchanged listing of ${first.length} views cost ${reread} reads, the first ${read}`)
})

test("a run's start reads the root line back only to its last decision", async t => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), trace => { if (trace.kind === "memory.get") reads++ })
  const root = memory.append(contextDescriptorData({ name: "conversation", description: "conversation", parameters: { type: "object" } }, 0), [memory.append(Buffer.from("conversation"), [])])
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000, model: () => ({ generate: async () => ScriptedModel.say("done") }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  t.after(() => world.shutdown())
  for (let n = 0; n < 300; n++) await world.publish("host:grow", () => ({ value: appendValue(memory, { id: "grow", n }) }))
  await world.input([{ kind: "text", text: "Hello" }])
  reads = 0
  await machine.run(1, undefined, true)
  assert.ok(reads < 40, `a run began by reading ${reads} blocks of a line of more than 300 events`)
})

test("an admission reads the person's clock back only to where the line was last read, however long since they typed", async t => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), trace => { if (trace.kind === "memory.get") reads++ })
  const routine = (name: string) => memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), [memory.append(Buffer.from(name), [])])
  const root = routine("conversation"), listen = routine("listen")
  let generations = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000, utcNow: () => new Date().toISOString(),
    model: target => ({ generate: async () => {
      if (!target.equals(listen)) return ScriptedModel.say("Noted.")
      generations++
      return { items: [], finishReason: "yield" as const }
    } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 100 })
  t.after(() => world.shutdown())
  await world.accept([{ kind: "text", text: "Hello" }], { clock: { offset: 180, zone: "Europe/Moscow" } })
  await world.resume()
  const turns = async (silent: number): Promise<number> => {
    // The chat stays silent while other work lands on the root line; the session is spoken to meanwhile.
    for (let n = 0; n < silent; n++) await world.publish("host:grow", () => ({ value: appendValue(memory, { id: "grow", n }) }))
    const session = await world.launch(listen, appendValue(memory, {}))
    const waiting = async (count: number) => { for (let n = 0; n < 500 && generations < count; n++) await tick() }
    await waiting(generations + 1)
    reads = 0
    for (let turn = 0; turn < 5; turn++) {
      const before = generations
      await world.acceptTo(session, [{ kind: "text", text: `More ${turn}` }])
      await waiting(before + 1)
    }
    return reads
  }
  // Views read a bounded tail of the root line; past it, nothing an admission reads may grow with the silence.
  const short = await turns(200), long = await turns(600)
  assert.ok(long - short < 100, `five admissions read ${short} blocks after 200 silent root events and ${long} after 800`)
})
