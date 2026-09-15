import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { HostScheduler, createHostYield } from "../adapters/scheduling/host-yield.ts"

test("a wide owner cannot monopolize turns ahead of other runnable machines", async () => {
  const scheduler = new HostScheduler()
  const a = createHostYield(scheduler), b = createHostYield(scheduler), c = createHostYield(scheduler)
  const order: string[] = []
  const noisy = Array.from({ length: 100 }, () => a().then(() => { order.push("a") }))
  await Promise.all([...noisy, b().then(() => { order.push("b") }), c().then(() => { order.push("c") })])
  assert.deepEqual(order.slice(0, 3), ["a", "b", "c"])
  assert.equal(order.length, 102)
  scheduler.close()
})

test("owner cancellation removes queued work and cannot revive after remount", async () => {
  const scheduler = new HostScheduler({ pending: 3, perOwner: 2 })
  const lifetime = new AbortController(), owner = createHostYield(scheduler, lifetime.signal)
  const first = assert.rejects(owner(), /retired/), second = assert.rejects(owner(), /retired/)
  lifetime.abort(new Error("retired"))
  await Promise.all([first, second])
  await assert.rejects(owner(), /retired/)
  await createHostYield(scheduler)()
  scheduler.close()
})

test("bounded scheduling rejects excess work, releases cancelled capacity and closes pending turns", async () => {
  const scheduler = new HostScheduler({ pending: 2, perOwner: 1 })
  const a = createHostYield(scheduler), b = createHostYield(scheduler), c = createHostYield(scheduler)
  const pending = a()
  await assert.rejects(a(), /admission is full/)
  const other = b()
  await assert.rejects(c(), /admission is full/)
  await Promise.all([pending, other])
  const ended = assert.rejects(c(), /closed/)
  scheduler.close()
  await ended
  await assert.rejects(a(), /closed/)
})

test("an expired turn is refused even if its immediate runs before its timeout callback", async t => {
  const scheduler = new HostScheduler({ waitMs: 1000 })
  let now = 0
  t.mock.method(performance, "now", () => now)
  const expired = assert.rejects(createHostYield(scheduler)(), /timed out/)
  now = 1001
  await tick()
  await expired
  await createHostYield(scheduler)()
  scheduler.close()
})

test("sustained fanout rotates machines while network waits leave admission available", async t => {
  const scheduler = new HostScheduler()
  const order: number[] = []
  let release!: () => void
  const network = new Promise<void>(resolve => { release = resolve })
  const waiting = createHostYield(scheduler)().then(() => network)
  const owners = Array.from({ length: 10 }, () => createHostYield(scheduler))
  const began = performance.now()
  const jobs = owners.flatMap((next, owner) => Array.from({ length: 100 }, () => next().then(() => { order.push(owner) })))
  await Promise.all(jobs)
  for (let offset = 0; offset < 1000; offset += 10) assert.deepEqual(order.slice(offset, offset + 10), owners.map((_, at) => at))
  assert.equal(order.length, 1000)
  t.diagnostic(JSON.stringify({ owners: owners.length, admitted: jobs.length, elapsedMs: performance.now() - began }))
  release()
  await waiting
  scheduler.close()
})
