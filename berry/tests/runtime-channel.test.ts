import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { RuntimeChannel, type RuntimeRoute } from "../adapters/transport/runtime-channel.ts"
import type { Json } from "../utils/json.ts"

const route = (machine = "alice", incarnation = "first"): RuntimeRoute => ({ machine, revision: "placement-1", incarnation })
const latch = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const pair = (t: TestContext) => {
  const a = new RuntimeChannel(async message => { b.receive(structuredClone(message)) })
  const b = new RuntimeChannel(async message => { a.receive(structuredClone(message)) })
  t.after(() => { a.close(); b.close() })
  return { a, b }
}

test("one channel interleaves separate mounts and bidirectional requests", async t => {
  const { a, b } = pair(t), held = latch(), entered = latch()
  b.bind(route(), async () => { entered.resolve(); await held.promise; return "alice" })
  b.bind(route("bob"), async value => value)
  a.bind(route(), async () => "placement")
  const alice = a.request(route(), null)
  await entered.promise
  assert.equal(await a.request(route("bob"), "bob"), "bob")
  assert.equal(await b.request(route(), null), "placement")
  held.resolve()
  assert.equal(await alice, "alice")
})

test("reply requires the request identity and exact immutable mount route", async t => {
  const frames: Json[] = []
  const channel = new RuntimeChannel(async message => { frames.push(message) })
  t.after(() => channel.close())
  const address = { ...route() }
  let settled = false
  const pending = channel.request(address, null).then(value => { settled = true; return value })
  const frame = frames[0] as { id: string; route: RuntimeRoute }
  address.incarnation = "changed-after-dispatch"
  for (const wrong of [route("bob"), route("alice", "second"), { ...route(), revision: "placement-2" }]) {
    channel.receive({ kind: "response", id: frame.id, route: wrong, value: "stale" })
  }
  await Promise.resolve()
  assert.equal(settled, false)
  assert.deepEqual(frame.route, route())
  channel.receive({ kind: "response", id: frame.id, route: route(), value: "current" })
  assert.equal(await pending, "current")
})

test("retiring a route cancels its work and a replacement cannot receive its late result", async t => {
  const { a, b } = pair(t), entered = latch(), held = latch()
  let oldSignal: AbortSignal | undefined
  const retire = b.bind(route(), async (_value, signal) => { oldSignal = signal; entered.resolve(); await held.promise; return "old" })
  const old = a.request(route(), null, { timeoutMs: 30 })
  const rejected = assert.rejects(old, /timed out/)
  await entered.promise
  retire()
  assert.ok(oldSignal?.aborted)
  assert.throws(() => b.bind(route(), async () => null), /unavailable/)
  b.bind(route("alice", "second"), async () => "new")
  assert.equal(await a.request(route("alice", "second"), null), "new")
  held.resolve()
  await rejected
})

test("request cancellation reaches the owner without replaying the operation", async t => {
  const { a, b } = pair(t), entered = latch(), ended = latch(), held = latch()
  let calls = 0
  b.bind(route(), async (_value, signal) => {
    calls++; entered.resolve()
    signal.addEventListener("abort", ended.resolve, { once: true })
    await held.promise
    return "late"
  })
  const controller = new AbortController()
  const pending = a.request(route(), null, { signal: controller.signal })
  const rejected = assert.rejects(pending, /cancelled/)
  await entered.promise
  controller.abort()
  await Promise.all([ended.promise, rejected])
  held.resolve()
  assert.equal(calls, 1)
})

test("cancelled unsettled handlers retain capacity while other mounts can progress", async t => {
  const { a, b } = pair(t), held = latch()
  let calls = 0
  b.bind(route(), async () => { calls++; await held.promise; return null })
  b.bind(route("bob"), async () => "available")
  const controllers = Array.from({ length: 64 }, () => new AbortController())
  const pending = controllers.map(controller => assert.rejects(a.request(route(), null, { signal: controller.signal }), /cancelled/))
  await delay(0)
  for (const controller of controllers) controller.abort()
  await Promise.all(pending)
  await assert.rejects(a.request(route(), null), /remote runtime operation failed/)
  assert.equal(calls, 64)
  assert.equal(await a.request(route("bob"), null), "available")
  held.resolve()
})

test("channel bounds pending requests and payloads and closes outstanding work", async t => {
  const channel = new RuntimeChannel(async () => {})
  t.after(() => channel.close())
  await assert.rejects(channel.request(route(), "x".repeat(65_536)), /bound/)
  const pending = Array.from({ length: 128 }, () => assert.rejects(channel.request(route(), null), /closed/))
  await assert.rejects(channel.request(route("bob"), null), /admission is full/)
  channel.close()
  assert.ok(channel.signal.aborted)
  await Promise.all(pending)
  await assert.rejects(channel.request(route(), null), /closed/)
})

test("a malformed incoming frame closes the control lifetime", async () => {
  const channel = new RuntimeChannel(async () => {})
  const rejected = assert.rejects(channel.request(route(), null), /closed/)
  channel.receive({ kind: "request", route: { machine: "alice" }, id: "1", value: null })
  assert.ok(channel.signal.aborted)
  await rejected
})

test("elapsed deadlines reject replies and queued handlers before timer callbacks run", async t => {
  let now = 0
  t.mock.method(performance, "now", () => now)
  const frames: Json[] = []
  const channel = new RuntimeChannel(async message => { frames.push(message) })
  t.after(() => channel.close())
  const rejected = assert.rejects(channel.request(route(), null, { timeoutMs: 10 }), /timed out/)
  const frame = frames[0] as { id: string }
  now = 11
  channel.receive({ kind: "response", id: frame.id, route: route(), value: "late" })
  await rejected
  let entered = false
  channel.bind(route(), async () => { entered = true; return null })
  channel.receive({ kind: "request", id: "queued", route: route(), value: null })
  now += 30_001
  await delay(0)
  assert.equal(entered, false)
  assert.equal(frames.some(frame => (frame as { kind: string }).kind === "response"), false)
})
