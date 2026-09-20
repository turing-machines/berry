import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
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
  assert.equal(f.world.sessions().length, 1)
  const controller = new AbortController()
  const pending = executeIndependent(f.memory, f.world, target, {}, 1000, controller.signal)
  const rejected = assert.rejects(pending, /stop caller/)
  for (let n = 0; f.world.sessions().length === 1 && n < 100; n++) await tick()
  controller.abort(new Error("stop caller"))
  await rejected
  for (let n = 0; f.world.sessions()[1]?.status !== "terminal" && n < 100; n++) await tick()
  assert.equal(f.world.sessions()[1]?.status, "terminal")
})

test("execution wait closes a synchronously notified subscription and observes abort during subscription", async t => {
  const f = await fixture(t)
  const identity = f.world.sessions()[0]!.sessid
  let terminal = false, removed = 0
  const port = { sessions: () => [{ sessid: identity, status: terminal ? "terminal" : "waiting" }],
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
