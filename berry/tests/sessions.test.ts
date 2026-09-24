import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { Machine } from "../machine.ts"
import type { Context, Generation } from "../model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { Address } from "../memory/address.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { MessageTool, SEND_DEFINITION } from "../world/message-tool.ts"
import { World } from "../world/world.ts"
import { Conversation } from "../server/conversation.ts"
import { BerryServer } from "../server/server.ts"
import type { StatePage, WireConversation, WireSession } from "../server/wire.ts"

const parked: Generation = { items: [], finishReason: "yield" }
const tick = async () => { await setImmediate(); await setImmediate() }
const until = async (condition: () => boolean) => {
  for (let n = 0; n < 300; n++) { if (condition()) return; await tick() }
  throw new Error("Computation did not reach the expected state")
}
async function fixture(generate: (name: string, context: Context, signal?: AbortSignal) => Promise<Generation>, steps = 20, maxSessions = 32) {
  const memory = volatileMemory()
  const heads = new VolatileHead()
  const tools = [appendValue(memory, SEND_DEFINITION)]
  const descriptor = (name: string, others: readonly Address[] = [], session = false) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    const edges = edgeSet([system, ...tools, ...others])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" }, ...(session ? { session: true as const } : {}) }, edges.findIndex(edge => edge.equals(system))), edges)
  }
  // The worker declares itself a session: called by name from the chat, it runs as one and the receipt names it.
  const worker = descriptor("worker", [], true)
  const root = descriptor("root", [worker])
  const machine: Machine = new Machine({ memory, heads, resultBytes: 16_000, maxSessions,
    tools: [new MessageTool(async (...args) => (await machine.send(...args)))],
    model: target => ({ generate: (context, signal) => generate(target.equals(root) ? "root" : "worker", context, signal) }),
  })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: steps })
  const finish = (sessid: Address) => world.finish(sessid, appendContent(memory, [{ kind: "text", text: "Finished" }]))
  return { memory, heads, machine, world, worker, root, finish }
}

test("request and continues are ordinary arguments without a composed routing policy", { timeout: 5000 }, async t => {
  let rootTurns = 0, workers = 0
  const f = await fixture(async name => {
    if (name === "worker") { workers++; return parked }
    if (++rootTurns === 1) return ScriptedModel.call("worker", { request: "First" })
    if (rootTurns === 2) return ScriptedModel.call("worker", { request: "Second", continues: reference(f.world.sessions({ ended: true })[1]!.sessid) })
    return ScriptedModel.say("Launched")
  })
  t.after(() => f.world.shutdown())
  void f.world.resume()
  await until(() => workers === 2)
  assert.equal(f.world.sessions({ ended: true }).length, 3, "the second invocation has its own origin")
  for (const session of f.world.sessions({ ended: true }).slice(1)) await f.finish(session.sessid)
  await f.world.resume()
})

test("independent session identities preserve a resting chat, accept messages and keep completed feeds after reconstruction", { timeout: 5000 }, async () => {
  const received: Context[] = []
  let workerTurns = 0
  const f = (await fixture(async (name, context) => {
    if (name === "root") { received.push(context); return ScriptedModel.say("Chat response") }
    if (++workerTurns === 2) return ScriptedModel.call("send", { to: "caller", value: "A delegated request" })
    return { ...parked, items: [{ kind: "text", text: "Spoken response" }] }
  }))
  try {
    await f.world.input([{ kind: "text", text: "Chat input" }])
    const chatSessid = f.machine.registers.sessid
    const sessid = (await f.world.launch(f.worker, appendValue(f.memory, { initial: true })))
    await until(() => workerTurns === 1)
    await tick()
    assert.notEqual(sessid.toString(), chatSessid.toString())
    assert.equal(f.world.execution(sessid)?.registers.frame, undefined)
    assert.equal(f.world.status, "ready", "the external launch receipt stands on the caller's line")
    assert.equal(received.length, 1, "launch admission does not block or regenerate the chat")
    assert.equal(f.world.busy, true)
    await f.world.acceptTo(sessid, [{ kind: "text", text: "A spoken request" }])
    await until(() => received.length === 2)
    assert.ok(received[1]!.messages.some(message => message.content.some(part => part.kind === "data" && new TextDecoder().decode(part.data).includes("A delegated request"))))
    assert.equal(received[0]!.request, received[1]!.request)
    await f.finish(sessid)
    await f.world.resume()
    await assert.rejects(async () => (await f.world.acceptTo(sessid, [{ kind: "text", text: "Too late" }])), /closed/)
    const exported = f.machine.export()
    const restoredMemory = volatileMemory()
    const restoredHead = importBundle(restoredMemory, exported)
    const restoredHeads = new VolatileHead()
    restoredHeads.compareExchange(undefined, restoredHead)
    const restored = new Machine({ memory: restoredMemory, heads: restoredHeads, resultBytes: 16_000,
      tools: [new MessageTool(() => { throw new Error("No replay") })],
      model: () => ({ generate: async () => { throw new Error("Reading cannot execute") } }),
    })
    await restored.start()
    assert.equal(restored.execution(sessid)?.status, "terminal")
    const view = new Conversation({ head: restored.head, read: address => restored.read(address) })
    const history = view.page(restored.execution(sessid)!.registers.head)
    assert.match(JSON.stringify(history.messages), /A spoken request/)
    assert.match(JSON.stringify(history.messages), /Spoken response/)
    const main = view.page()
    assert.doesNotMatch(JSON.stringify(main.messages), /A spoken request/)
  } finally { await f.world.shutdown() }
})

test("launch records one independent origin and receipt atomically and never joins its return", { timeout: 5000 }, async () => {
  let rootTurns = 0, workerTurns = 0
  const f = (await fixture(async name => name === "root"
    ? ++rootTurns === 1 ? ScriptedModel.call("worker", { task: "Independent work" }) : ScriptedModel.say("Caller finished")
    : (++workerTurns, parked)))
  try {
    const running = f.world.resume()
    await until(() => rootTurns === 2 && workerTurns === 1)
    await tick()
    const session = f.world.sessions({ ended: true }).find(session => !session.sessid.equals(f.machine.registers.sessid))!
    assert.equal(f.world.status, "terminal")
    assert.equal(f.world.working(), false)
    const launch = f.world.trace().events.find(entry => entry.event.kind === "session")!
    const next = f.world.trace().events.find(entry => entry.event.kind === "result" && entry.event.predecessor.equals(launch.address))
    assert.ok(next?.event.kind === "result", "launch receipt and session selection are one published suffix")
    assert.deepEqual(JSON.parse(new TextDecoder().decode(f.memory.get(next.event.value)!.data())), { sessid: reference(session.sessid) })
    await f.finish(session.sessid)
    await running
    assert.equal(rootTurns, 2, "a result with words for the person reaches the root, the person's conversation, as its message: it wakes nothing")
    assert.ok(f.world.trace().events.some(({ event }) => event.kind === "input" && event.origin?.via === "runtime:return" && event.wake === false), "and it stands on the root's line as evidence")
  } finally { await f.world.shutdown() }
})

test("chat cancellation and frame budgets do not cancel an independent computation", { timeout: 5000 }, async () => {
  let waiting = false, turns = 0
  const f = (await fixture(async (name, context, signal) => {
    if (name === "worker") { turns++; return parked }
    if (context.messages.some(message => message.role === "user" && message.origin?.via === "runtime:return")) return ScriptedModel.say("Received")
    waiting = true
    return new Promise<Generation>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }))
  }, 1))
  try {
    const sessid = (await f.world.launch(f.worker, appendValue(f.memory, {})))
    // A launch runs the session alone; the chat is asked for on its own.
    void f.world.resume().catch(() => undefined)
    await until(() => waiting && turns === 1)
    await f.world.interrupt()
    assert.equal(f.world.execution(sessid)?.status, "waiting")
    assert.equal(f.world.working(), false)
    await f.finish(sessid)
    await f.world.resume()
  } finally { await f.world.shutdown() }
})

test("transport projects a durable session chip and reads its feed through the ordinary endpoint", { timeout: 5000 }, async () => {
  let turns = 0
  const f = (await fixture(async name => name === "root" ? ScriptedModel.say("Chat") : (++turns, { ...parked, items: [{ kind: "text", text: "Independent response" }] })))
  const server = new BerryServer({ world: f.world })
  await server.listen(0, "127.0.0.1")
  const base = `http://127.0.0.1:${server.address()!.port}`
  try {
    const sessid = (await f.world.launch(f.worker, appendValue(f.memory, {})))
    await until(() => turns === 1)
    const main = await (await fetch(`${base}/conversation`)).json() as WireConversation
    const chip = main.messages.find(message => message.session)!
    assert.equal(chip.session!.sessid, sessid.toString())
    const selected = await (await fetch(`${base}/conversation?sessid=${sessid}`)).json() as WireConversation
    assert.match(JSON.stringify(selected.messages), /Independent response/)
    const scoped = await (await fetch(`${base}/state?sessid=${sessid}`)).json() as StatePage
    assert.equal(scoped.head, selected.head)
    const state = await (await fetch(`${base}/state`)).json() as StatePage
    assert.equal(state.busy, false)
    await f.finish(sessid)
    const completed = await (await fetch(`${base}/conversation`)).json() as WireConversation
    const finalChip = completed.messages.find(message => message.session)!
    assert.equal(finalChip.id, chip.id)
    assert.equal(finalChip.session!.status, "terminal")
    assert.equal(readEvent(f.memory, sessid).kind, "origin")
  } finally { await server.close(); await f.world.shutdown() }
})

test("the Stop road: a world alone keeps the chat's Stop and refuses a named session, and the sessions list says a session ended interrupted", { timeout: 5000 }, async () => {
  let turns = 0
  const f = (await fixture(async name => name === "root" ? ScriptedModel.say("Chat") : (++turns, parked)))
  const server = new BerryServer({ world: f.world })
  await server.listen(0, "127.0.0.1")
  const base = `http://127.0.0.1:${server.address()!.port}`
  const post = (body: unknown) => fetch(`${base}/interrupt`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  try {
    const sessid = await f.world.launch(f.worker, appendValue(f.memory, {}))
    await until(() => turns === 1)
    assert.equal((await post({ session: 7 })).status, 400, "an interrupt names a session or nothing")
    assert.equal((await post({ session: `sha256:${sessid}` })).status, 409, "what a named session's Stop means is the sessions' law: a world alone has the chat's Stop")
    assert.equal((await post({})).status, 200, "no session named is the chat's own Stop, as it always was")
    assert.equal(await f.world.interrupt(sessid, { by: "person" }), true, "the machine ends the session cancelled")
    const listed = (await (await fetch(`${base}/sessions`)).json() as WireSession[]).find(session => session.sessid === sessid.toString())!
    assert.equal(listed.status, "terminal")
    assert.equal(listed.caller, f.world.sessions({ ended: true })[0]!.sessid.toString(), "the public session keeps its caller after interruption")
    assert.equal(listed.cancelled, true, "the list says the session ended interrupted, not with a result")
    assert.equal(await f.world.interrupt(sessid, { by: "person" }), false, "a session that ended is not interrupted again")
  } finally { await server.close(); await f.world.shutdown() }
})

test("the sessions list says which of the three ways a session ended, failed told from returned, and titles a session by the person's words, never by the line's elaboration of them", { timeout: 5000 }, async () => {
  // Phone tape 2026-09-20T00:22-00:25Z: the wire carried only `cancelled`, so a task whose generation had failed
  // read "Ended · 2:59" as a success does, under a title the chat had invented.
  let launches = 0
  const f = await fixture(async (name, context) => {
    if (name === "worker") { if (/specification/.test(context.argument?.text ?? "")) throw new Error("invalid_model_request"); return ScriptedModel.say("Three quotes: A, B and C") }
    const quotes = /latest quotes/.test(JSON.stringify(context.messages))
    if (launches >= (quotes ? 2 : 1)) return ScriptedModel.say("Underway")
    launches++
    return ScriptedModel.call("worker", { title: quotes ? "Latest quotes" : "Film website", request: quotes ? "Find the three latest quotes" : "An invented specification of one self-contained file with sections and texts" })
  })
  const server = new BerryServer({ world: f.world })
  await server.listen(0, "127.0.0.1")
  const base = `http://127.0.0.1:${server.address()!.port}`
  const listed = async (): Promise<WireSession[]> => (await (await fetch(`${base}/sessions`)).json() as WireSession[]).filter(session => session.kind === "task")
  try {
    await f.world.input([{ kind: "text", text: "make a site like an old film" }])
    await until(() => f.world.sessions({ ended: true }).slice(1).every(session => session.status === "terminal") && !f.world.busy)
    const [failed] = await listed()
    assert.equal(failed!.status, "terminal")
    assert.equal(failed!.failed, true, "the list says the session failed")
    assert.equal(failed!.cancelled, undefined, "exactly one of the three")
    assert.equal(failed!.title, "Film website", "the invocation supplies the title")
    const chip = (await (await fetch(`${base}/conversation`)).json() as WireConversation).messages.find(message => message.session)!
    assert.equal(chip.session!.failed, true, "the feed's chip carries the same fact")
    await f.world.input([{ kind: "text", text: "and the three latest quotes" }])
    await until(() => f.world.sessions({ ended: true }).length === 3 && f.world.sessions({ ended: true }).slice(1).every(session => session.status === "terminal") && !f.world.busy)
    const returned = (await listed()).find(session => session.sessid !== failed!.sessid)!
    assert.equal(returned.status, "terminal")
    assert.equal(returned.failed, undefined, "a session that returned reads as before")
    assert.equal(returned.cancelled, undefined)
    assert.equal(returned.title, "Latest quotes")
  } finally { await server.close(); await f.world.shutdown() }
})

test("a root model failure is not projected into an independent session feed", { timeout: 5000 }, async () => {
  let failed = false, turns = 0, rootTurns = 0
  const f = await fixture(async name => {
    if (name === "worker") { turns++; return parked }
    rootTurns++
    if (failed) throw new Error("root-only failure")
    return parked
  })
  const server = new BerryServer({ world: f.world })
  await server.listen(0, "127.0.0.1")
  const base = `http://127.0.0.1:${server.address()!.port}`
  try {
    const sessid = await f.world.launch(f.worker, appendValue(f.memory, {}))
    void f.world.resume().catch(() => undefined)
    await until(() => turns === 1 && rootTurns === 1 && !f.world.working())
    await f.finish(sessid)
    await f.world.interrupt()
    await until(() => !f.world.busy)
    failed = true
    await f.world.accept([{ kind: "text", text: "Trigger root failure" }])
    await until(() => f.world.failure !== undefined)
    const root = await (await fetch(`${base}/state`)).json() as StatePage
    const child = await (await fetch(`${base}/state?sessid=${sessid}`)).json() as StatePage
    assert.equal(root.failure, "root-only failure")
    assert.equal(child.failure, undefined, "the root run's failure is the root's own")
    assert.equal(child.status, "terminal")
  } finally { await server.close(); await f.world.shutdown() }
})

test("session admission bounds residency without charging ended history or mutating a rejected launch", { timeout: 5000 }, async () => {
  let turns = 0
  const f = (await fixture(async name => name === "root" ? ScriptedModel.say("Chat") : (++turns, parked), 20, 2))
  try {
    const first = (await f.world.launch(f.worker, appendValue(f.memory, {})))
    await until(() => turns === 1)
    const head = f.world.head
    await assert.rejects(async () => (await f.world.launch(f.worker, appendValue(f.memory, {}))), /concurrent computation limit/)
    assert.ok(f.world.head.equals(head))
    await f.finish(first)
    const second = (await f.world.launch(f.worker, appendValue(f.memory, {})))
    assert.ok(!second.equals(first))
    await until(() => turns === 2)
    await f.finish(second)
    await f.world.resume()
    assert.equal(f.world.sessions({ ended: true }).length, 3, "both ended histories remain selected")
  } finally { await f.world.shutdown() }
})

test("a session exhausts its own budget without failing the chat or another session", { timeout: 5000 }, async () => {
  let rootTurns = 0, healthyTurns = 0
  const f = (await fixture(async (name, context) => {
    if (name === "root") { rootTurns++; return ScriptedModel.say("Chat") }
    if (context.argument?.text.includes("exhaust")) return ScriptedModel.call("nonexistent", {})
    healthyTurns++
    return parked
  }, 2))
  try {
    const broken = (await f.world.launch(f.worker, appendValue(f.memory, { exhaust: true })))
    const healthy = (await f.world.launch(f.worker, appendValue(f.memory, {})))
    void f.world.resume().catch(() => undefined)
    await until(() => f.world.execution(broken)?.status === "terminal" && healthyTurns === 1)
    assert.equal(f.world.execution(healthy)?.status, "waiting")
    assert.ok(rootTurns >= 1 && rootTurns <= 2, "the caller consumes the failed result, possibly with its initial turn")
    assert.equal(f.world.failure, undefined)
    await f.finish(healthy)
    await f.world.resume()
  } finally { await f.world.shutdown() }
})
