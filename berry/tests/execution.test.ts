import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { AssistantSessions } from "../composition/assistant-sessions.ts"
import { SESSIONS_VIA } from "../composition/assistant-delivery.ts"
import { IndependentExecution, executeIndependent, type ExecutionWorld } from "../composition/execution.ts"
import { VoiceCalls } from "../composition/voice-calls.ts"
import { Machine } from "../machine.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData, type ContextPolicy } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent, readEvent } from "../processor/record.ts"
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
  const assistant = new AssistantSessions(f.memory, () => f.world, { chat: f.root, voice, summaries: { voice: summary } })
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
  const task = f.routine("research"), summary = f.routine("report")
  const old = new AssistantSessions(f.memory, () => f.world, { chat: f.root, task, summaries: { voice: summary } })
  await old.retain()
  const identity = await f.world.launch(task, appendValue(f.memory, { request: "Research this" }))
  await f.world.finish(identity, appendContent(f.memory, [{ kind: "text", text: "The result" }]))
  const changed = new AssistantSessions(f.memory, () => f.world, { chat: f.root, task: f.routine("research", "Revised instructions"), summaries: {} })
  assert.equal(changed.hidden(summary), true)
  assert.equal(changed.isTask(identity), true)
  assert.equal(changed.hidden(f.routine("report", "Unrelated library report")), false)
  await changed.deliver()
  assert.equal(changed.published(identity.toString()), true, "an old execution still receives its application's delivery")
  await changed.deliver()
  const publications = f.world.trace().events.filter(entry => entry.event.kind === "input" && entry.event.origin?.via === SESSIONS_VIA)
  assert.equal(publications.length, 1)
})

test("upgrading pre-binding histories freezes old roles once and never applies their name rules to new launches", async t => {
  const f = await fixture(t)
  const oldVoice = f.routine("voice", "Old distribution"), currentVoice = f.routine("voice", "New distribution")
  const old = await f.world.launch(oldVoice, appendValue(f.memory, {}))
  const routines = { chat: f.root, voice: currentVoice, summaries: {} }
  const assistant = new AssistantSessions(f.memory, () => f.world, routines)
  await assistant.upgradeBindings()
  assert.equal(assistant.isCall(old), true)
  const unrelated = f.routine("voice", "Unrelated library routine")
  const fresh = await f.world.launch(unrelated, appendValue(f.memory, {}))
  const restored = new AssistantSessions(f.memory, () => f.world, routines)
  await restored.upgradeBindings()
  assert.equal(restored.isCall(old), true)
  assert.equal(restored.isCall(fresh), false)
  assert.equal(restored.isTask(fresh), false)
})

test("summary admission failure permits retry and concurrent owners commit only one launch", async t => {
  const f = await fixture(t)
  const summary = f.routine("report")
  const routines = { chat: f.root, summaries: { voice: summary } }
  const assistant = new AssistantSessions(f.memory, () => f.world, routines)
  const source = appendValue(f.memory, { transcript: "Hello" })
  const ending = { source, link: "session:source", transcript: ["you: Hello"] }
  const publish = f.world.publish.bind(f.world)
  let attempts = 0
  t.mock.method(f.world, "publish", async (via: Parameters<typeof publish>[0], derive: Parameters<typeof publish>[1]) => {
    if (attempts === 0) { attempts++; throw new Error("admission temporarily refused") }
    return publish(via, head => {
      const proposal = derive(head)
      if (proposal?.effect?.kind === "launch") attempts++
      return proposal
    })
  })
  await assistant.summarize("voice", ending)
  const replacement = new AssistantSessions(f.memory, () => f.world, routines)
  await Promise.all([assistant.summarize("voice", ending), replacement.summarize("voice", ending)])
  assert.equal(attempts, 2)
  await new AssistantSessions(f.memory, () => f.world, routines).summarize("voice", ending)
  assert.equal(attempts, 2)
  assert.equal(f.world.sessions().filter(session => { const origin = readEvent(f.memory, session.sessid); return origin.kind === "origin" && origin.target.equals(summary) }).length, 1)
})

test("stopping the assistant invalidates queued delivery without discarding the graph result", async t => {
  const f = await fixture(t)
  const task = f.routine("research")
  const assistant = new AssistantSessions(f.memory, () => f.world, { chat: f.root, task, summaries: {} })
  const identity = await f.world.launch(task, appendValue(f.memory, {}))
  await f.world.finish(identity, appendContent(f.memory, [{ kind: "text", text: "Done" }]))
  assistant.start()
  assistant.stop()
  await tick()
  assert.equal(assistant.published(identity.toString()), false)
  await assistant.deliver()
  assert.equal(assistant.published(identity.toString()), true)
})
