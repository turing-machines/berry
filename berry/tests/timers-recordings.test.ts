import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { Machine, type HeadStorage } from "../machine.ts"
import { World } from "../world/world.ts"
import { Timers } from "../world/timers.ts"
import { Recordings } from "../world/recordings.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context, Generation } from "../model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"
import { Conversation } from "../server/conversation.ts"
import { Notices } from "../server/notices.ts"
import { feedRows } from "../clients/app/src/feed-rows.ts"

const NOW = Date.parse("2026-09-16T12:00:00Z")
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = [], session = false) => {
  const system = memory.append(Buffer.from(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" }, ...(session ? { session: true } : {}) }, edges.findIndex(edge => edge.equals(system))), edges)
}
const valueAt = (memory: Memory, address: Address) => jsonObject(decodeJson(memory.get(address)!.data()), "test value")
const until = async (condition: () => boolean) => {
  for (let n = 0; n < 500; n++) { if (condition()) return; await tick() }
  throw new Error("condition timed out")
}
async function fixture(options: { memory?: Memory; heads?: HeadStorage; generate?: (name: string, context: Context, turn: number) => Promise<Generation> } = {}) {
  const memory = options.memory ?? volatileMemory(), heads = options.heads ?? new VolatileHead()
  let world!: World, now = NOW
  const callbacks = new Set<() => void>()
  const faults: unknown[] = [], contexts: Context[] = []
  const timers = new Timers(memory, () => world, {
    now: () => now, later: callback => { callbacks.add(callback); return () => { callbacks.delete(callback) } }, fault: error => { faults.push(error) },
  }, { entries: 128, valueBytes: 65536 })
  const recordings = new Recordings(memory, () => world, { entries: 128, valueBytes: 65536 })
  const worker = descriptor(memory, "worker")
  const background = descriptor(memory, "background", [], true)
  const root = descriptor(memory, "root", [worker, appendValue(memory, timers.definition), appendValue(memory, recordings.definition)])
  const machine = new Machine({ memory, heads, resultBytes: 16000, tools: [timers, recordings], model: target => ({ generate: async context => {
    contexts.push(context)
    return options.generate?.(target.equals(root) ? "root" : "worker", context, contexts.length) ?? ScriptedModel.say("Done")
  } }) })
  if (heads.read()) await machine.start()
  else await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  world = new World(machine, { maxSteps: 20 })
  return { memory, heads, machine, world, timers, recordings, root, worker, background, contexts, faults,
    time: (instant: number) => { now = instant },
    clock: () => { const ready = [...callbacks]; callbacks.clear(); for (const callback of ready) callback() },
    close: async () => { await timers.close(); await world.shutdown() },
  }
}

test("passive recordings use no computation and retain ordered, idempotent chunks and immutable snapshots", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const opened = valueAt(f.memory, await f.recordings.open({ source: "test microphone" }))
  const id = opened.id as string
  const first = await f.recordings.append(id, 0, { text: "First", speaker: "A" })
  const second = await f.recordings.append(id, 1, { text: "Second", speaker: "B" })
  const replay = await f.recordings.append(id, 0, { speaker: "A", text: "First" })
  assert.ok(replay.equals(second))
  await assert.rejects(f.recordings.append(id, 0, "Changed"), /different content/)
  await assert.rejects(f.recordings.append(id, 3, "Gap"), /expects sequence 2/)
  assert.equal(valueAt(f.memory, first).count, 1)
  assert.equal(valueAt(f.memory, second).count, 2)
  const tail = valueAt(f.memory, parseReference(valueAt(f.memory, second).tail, "tail"))
  assert.equal(tail.sequence, 1)
  assert.equal(valueAt(f.memory, parseReference(tail.previous, "previous")).sequence, 0)
  assert.equal(f.contexts.length, 1)
  assert.equal(f.world.status, "terminal")
  assert.equal(f.world.sessions({ ended: true }).length, 1)
  const closed = await f.recordings.close(id)
  assert.equal(valueAt(f.memory, closed).status, "closed")
  await assert.rejects(f.recordings.append(id, 2, "Late"), /closed/)
  assert.ok((await f.recordings.append(id, 0, { text: "First", speaker: "A" })).equals(closed))
  assert.equal(f.recordings.list().length, 0)
})

test("recording reconstruction needs only the exported graph and processing uses an ordinary frame", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const id = valueAt(f.memory, await f.recordings.open()).id as string
  const snapshot = await f.recordings.append(id, 0, { text: "Evidence" })
  const other = valueAt(f.memory, await f.recordings.open()).id
  assert.notEqual(other, id, "equal metadata does not identify equal occurrences")
  const memory = volatileMemory(), head = importBundle(memory, f.world.export()), heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const g = await fixture({ memory, heads }); t.after(g.close)
  assert.ok(g.recordings.snapshot(id).equals(snapshot))
  await g.recordings.append(id, 1, { text: "Later evidence" })
  await g.world.invoke(g.worker, appendValue(memory, { source: reference(snapshot) }))
  await g.world.resume()
  assert.equal(g.world.sessions({ ended: true }).length, 1, "a child call is not a new recording session")
  assert.ok(g.world.trace().events.some(({ event }) => event.kind === "selection"))
  assert.equal(valueAt(memory, snapshot).count, 1)
  assert.equal(valueAt(memory, g.recordings.snapshot(id)).count, 2)
})

test("due and cancelled timers admit no early work; duplicate callbacks publish one activating input", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const state = valueAt(f.memory, await f.timers.set("2026-09-16T15:01:00+03:00", { kind: "input", to: "root", value: "Reminder" }))
  const id = state.id as string
  await f.timers.fire(id)
  assert.equal(f.contexts.length, 1)
  assert.equal(f.timers.pending().length, 1)
  f.time(NOW + 60_000)
  await Promise.all([f.timers.fire(id), f.timers.fire(id)])
  await f.world.resume()
  assert.equal(f.contexts.length, 2)
  assert.equal(f.timers.pending().length, 0)
  assert.equal(f.world.trace().events.filter(({ event }) => event.kind === "input" && event.origin?.via === "timer").length, 1)
  const fired = valueAt(f.memory, await f.timers.cancel(id))
  assert.equal(fired.status, "fired", "cancellation never pretends to retract admitted work")
  const cancelled = valueAt(f.memory, await f.timers.set("2026-09-16T12:01:00Z", { kind: "input", to: "root", value: "Cancel me" })).id as string
  await Promise.all([f.timers.cancel(cancelled), f.timers.fire(cancelled)])
  assert.equal(f.contexts.length, 2)
  assert.equal(f.timers.pending().length, 0)
})

test("overdue launch recovers without a second queue and creates one independent session", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const state = valueAt(f.memory, await f.timers.set("2026-09-16T12:01:00Z", { kind: "invoke", tool: reference(f.background), args: { task: "After restart" } }))
  const memory = volatileMemory(), head = importBundle(memory, f.world.export()), heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const g = await fixture({ memory, heads }); t.after(g.close)
  g.time(NOW + 120_000)
  g.timers.start(); g.clock()
  await until(() => g.timers.pending().length === 0)
  await g.world.resume()
  const session = g.world.sessions({ ended: true }).find(item => !item.sessid.equals(g.machine.registers.sessid))!
  assert.equal(g.world.sessions({ ended: true }).length, 2)
  assert.equal(g.world.execution(session.sessid)?.registers.frame, undefined)
  assert.equal(g.contexts.length, 2, "the returned result wakes its initiating conversation")
  await g.timers.fire(state.id as string)
  assert.equal(g.world.sessions({ ended: true }).length, 2)
})

test("background timer and recorder collection do not start a model; invoke uses the real connected tool", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const id = valueAt(f.memory, await f.recordings.open()).id as string
  await f.recordings.append(id, 0, { text: "Collected silently" })
  const background = valueAt(f.memory, await f.timers.set("2026-09-16T12:00:00Z", { kind: "input", to: "root", value: "Clock evidence", wake: false }))
  await f.timers.fire(background.id as string)
  assert.equal(f.contexts.length, 1)
  const close = valueAt(f.memory, await f.timers.set("2026-09-16T12:00:00Z", { kind: "invoke", tool: reference(appendValue(f.memory, f.recordings.definition)), args: { op: "close", id } }))
  await f.timers.fire(close.id as string)
  await f.world.resume()
  assert.equal(valueAt(f.memory, f.recordings.snapshot(id)).status, "closed", JSON.stringify(f.world.trace().events.filter(({ event }) => event.kind === "result").map(({ event }) => event.kind === "result" ? decodeJson(f.memory.get(event.value)!.data()) : null)))
  assert.equal(f.timers.pending().length, 0)
  assert.equal(f.contexts.length, 2, "ordinary tool completion resumes its caller")
})

test("a busy timer invoke cannot starve a due input that releases a yielded computation", { timeout: 5000 }, async t => {
  const f = await fixture({ generate: async (_name, _context, turn) => turn === 1 ? { items: [], finishReason: "yield" } : ScriptedModel.say("Done") }); t.after(f.close)
  const run = f.world.resume()
  await until(() => f.world.status === "waiting")
  const tool = reference(appendValue(f.memory, f.recordings.definition))
  await f.timers.set("2026-09-16T11:59:00Z", { kind: "invoke", tool, args: { op: "list" } })
  await f.timers.set("2026-09-16T12:00:00Z", { kind: "input", to: "root", value: "Continue" })
  f.timers.start(); f.clock()
  await run
  await tick()
  f.clock()
  await until(() => f.timers.pending().length === 0)
  await f.world.resume()
  assert.equal(f.faults.length, 0)
})

test("a closed destination records delivery failure and update preparation leaves obligations pending", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const session = await f.world.launch(f.worker, appendValue(f.memory, {}))
  await f.world.resume()
  const id = valueAt(f.memory, await f.timers.set("2026-09-16T12:00:00Z", { kind: "input", to: reference(session), value: "Too late" })).id as string
  assert.equal(f.world.quiesce(), true)
  await f.timers.fire(id)
  assert.equal(f.timers.pending().length, 1)
  f.world.release()
  await f.timers.fire(id)
  assert.equal(f.timers.pending().length, 0)
  assert.equal(valueAt(f.memory, await f.timers.cancel(id)).status, "failed")
})

test("model-requested scheduling publishes one obligation and its tool receipt together", async t => {
  const f = await fixture({ generate: async (_name, _context, turn) => turn === 1
    ? ScriptedModel.call("timer", { op: "set", at: "2026-09-16T12:01:00Z", action: { kind: "input", to: "root", value: "Later" } })
    : ScriptedModel.say("Scheduled") }); t.after(f.close)
  await f.world.resume()
  assert.equal(f.timers.pending().length, 1)
  const receipts = f.world.trace().events.filter(({ event }) => event.kind === "result")
  assert.equal(receipts.length, 1)
  const receipt = receipts[0]!.event
  assert.ok(receipt.kind === "result")
  assert.equal(valueAt(f.memory, receipt.value).id, f.timers.pending()[0]!.id)
  const memory = volatileMemory(), head = importBundle(memory, f.world.export()), heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const g = await fixture({ memory, heads }); t.after(g.close)
  await g.world.resume()
  assert.equal(g.contexts.length, 0)
  assert.equal(g.timers.pending().length, 1)
})

test("failed publication cannot claim a fire or create an executable effect; recovery retries pending work", async t => {
  const disk = new VolatileHead()
  let fail = false
  const heads: HeadStorage = { read: () => disk.read(), compareExchange: (before, after) => {
    if (fail) throw new Error("disk failed")
    return disk.compareExchange(before, after)
  } }
  const f = await fixture({ heads }); t.after(() => f.close().catch(() => undefined))
  await f.world.resume()
  const id = valueAt(f.memory, await f.timers.set("2026-09-16T12:00:00Z", { kind: "invoke", tool: reference(f.background), args: {} })).id as string
  const before = f.world.head
  fail = true
  await assert.rejects(f.timers.fire(id), /disk failed/)
  assert.ok(disk.read()!.equals(before))
  assert.equal(f.contexts.length, 1)
  const g = await fixture({ memory: f.memory, heads: disk }); t.after(g.close)
  assert.equal(g.timers.pending().length, 1)
  await g.timers.fire(id); await g.world.resume()
  assert.equal(g.world.sessions({ ended: true }).length, 2)
  assert.equal(g.timers.pending().length, 0)
})

test("simultaneous recorder deliveries serialize one sequence, and queued timer actions keep their admitted value", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const id = valueAt(f.memory, await f.recordings.open()).id as string
  const attempts = await Promise.allSettled([f.recordings.append(id, 0, "A"), f.recordings.append(id, 0, "B")])
  assert.equal(attempts.filter(item => item.status === "fulfilled").length, 1)
  assert.equal(valueAt(f.memory, f.recordings.snapshot(id)).count, 1)
  const action = { kind: "input" as const, to: "root", value: "Original" }
  const scheduled = f.timers.set("2026-09-16T12:00:00Z", action)
  action.value = "Changed after admission"
  const timer = valueAt(f.memory, await scheduled)
  await f.timers.fire(timer.id as string)
  await f.world.resume()
  const received = f.world.trace().events.find(({ event }) => event.kind === "input" && event.origin?.via === "timer")!.event
  assert.ok(received.kind === "input" && received.content[0]?.kind === "data")
  assert.equal(decodeJson(f.memory.get(received.content[0].address)!.data()), "Original")
})

test("timer refuses ambiguous or invalid dates and admission bounds without selecting a head", async t => {
  const f = await fixture(); t.after(f.close)
  const head = f.world.head
  for (const at of ["tomorrow", "2026-09-16T12:00:00", "2026-02-30T12:00:00Z", "2026-09-16T24:00:00Z"]) {
    await assert.rejects(f.timers.set(at, { kind: "input", to: "root", value: "Invalid" }), /timer.at/)
  }
  await assert.rejects(f.recordings.open("x".repeat(65536)), /exceeds/)
  assert.ok(f.world.head.equals(head))
  const timers = new Timers(f.memory, () => f.world, { now: () => NOW, later: () => () => {} }, { entries: 1, valueBytes: 4096 })
  const id = valueAt(f.memory, await timers.set("2026-09-16T12:00:00Z", { kind: "input", to: "root", value: "First" })).id as string
  await assert.rejects(timers.set("2026-09-16T12:00:00Z", { kind: "input", to: "root", value: "Second" }), /at most 1/)
  await timers.cancel(id)
  await timers.set("2026-09-16T12:00:00Z", { kind: "input", to: "root", value: "After cancellation" })
  assert.equal(timers.pending().length, 1)
})

test("a call's action is read once, at the admission, against the union its kind names; the default stands in the record", async t => {
  // Phone tape 2026-09-19T22:54–23:11Z: the flat action let {kind:"input", args} through the door, the tool's own
  // check refused it a generation later and listed `to` as received, the default having been filled before the check.
  const calls = [
    { op: "set", at: "2026-09-16T12:01:00Z", action: { kind: "input", value: "Later", args: { note: "stray" } } },
    { op: "set", at: "2026-09-16T12:01:00Z", action: { input: { to: "root", value: "Wrapped" } } },
    { op: "set", at: "2026-09-16T12:01:00Z", action: { kind: "input", to: "caller", value: "Nowhere" } },
    { op: "set", at: "2026-09-16T12:01:00Z", action: { kind: "say" } },
    { op: "set", at: "2026-09-16T12:01:00Z", action: { kind: "input", value: "For the root" } },
  ]
  const f = await fixture({ generate: async (_name, _context, turn) => turn <= calls.length ? ScriptedModel.call("timer", calls[turn - 1]!) : ScriptedModel.say("Scheduled") }); t.after(f.close)
  await f.world.resume()
  const refusals = f.world.trace().events.flatMap(({ event }) => event.kind === "rejection" ? [event.reason] : [])
  assert.equal(refusals.length, 4, "each malformed action is refused at the door, before anything is recorded or run")
  assert.match(refusals[0]!, /timer arguments\.action: args is not a field here; the fields are kind, to, value, wake/, "the variant the kind names refuses in its own words")
  assert.doesNotMatch(refusals[0]!, /Received fields/, "the tool's own check, which listed a filled default as received, is gone")
  assert.match(refusals[1]!, /matches no alternative; the alternatives are \{kind:"say", words\}, \{kind:"input", to, value, wake\?\}, \{kind:"invoke", args, tool\}/, "a wrapper form reads the kinds and their fields")
  assert.match(refusals[2]!, /timer arguments\.action\.to: expected "root" or string matching \^sha256:/, "a recipient that is neither reads what a recipient is")
  assert.match(refusals[3]!, /missing required field words/)
  assert.equal(f.world.trace().events.filter(({ event }) => event.kind === "result").length, 1, "one call was admitted and ran")
  assert.deepEqual(valueAt(f.memory, parseReference(f.timers.pending()[0]!.id, "id")).action,
    { kind: "input", value: "For the root", to: "root" }, "the root conversation is the recipient unless another is named: the schema's default, filled at the door")
})

test("a reminder for the person is its stored words, published at its time with no generation, and raises a notice", async t => {
  // Phone tape 2026-09-19T22:54–23:11Z: "ping me in 3 minutes" was an input of words for the person; the feed hides a
  // machine's input, and a generation paraphrased it 15.6 s late for 35 019 input tokens.
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const before = f.world.head
  const id = valueAt(f.memory, await f.timers.set("2026-09-16T12:03:00Z", { kind: "say", words: "Time to water the ferns." })).id as string
  const conversation = new Conversation(f.world)
  assert.ok(!conversation.page(f.world.head, []).messages.some(message => message.role === "assistant" && message.origin?.via === "host:timers"), "a pending reminder says nothing")
  f.time(NOW + 180_000)
  await Promise.all([f.timers.fire(id), f.timers.fire(id)])
  await f.world.resume()
  assert.equal(f.contexts.length, 1, "no model ran: the words are the host's publication")
  assert.equal(f.world.status, "terminal")
  const said = conversation.page(f.world.head, []).messages.filter(message => message.role === "assistant" && message.origin?.via === "host:timers")
  assert.equal(said.length, 1)
  assert.deepEqual(said[0]!.content, [{ kind: "text", text: "Time to water the ferns." }])
  assert.equal(said[0]!.time, "2026-09-16T12:03:00.000Z", "the reminder stands at the time it fired")
  assert.deepEqual(feedRows([said[0]!]).filter(row => row.kind === "message").length, 1, "the feed shows it as Berry's message")
  const page = await new Notices(f.world).page(f.world.head, before, false)
  assert.deepEqual(page.notices.map(notice => notice.body), ["Time to water the ferns."], "like any reply, it is a notice for a person who is not looking")
  assert.equal(valueAt(f.memory, await f.timers.cancel(id)).status, "fired")
  assert.equal(conversation.page(f.world.head, []).messages.filter(message => message.origin?.via === "host:timers" && message.role === "assistant").length, 1, "a cancel that came too late publishes nothing, so the words stand once")
})
