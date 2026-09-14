import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { FileIo } from "../adapters/resources/file-io.ts"

const gate = () => {
  let release!: () => void
  return { promise: new Promise<void>(resolve => { release = resolve }), release: () => release() }
}

test("file I/O leaves observation capacity during saturated transfers and rotates owners", async () => {
  const io = new FileIo({ transfers: 1 })
  const a = {}, b = {}, c = {}
  const held = gate(), started = gate()
  const order: string[] = []
  const first = io.transfer(a, 1, async () => { started.release(); await held.promise })
  await started.promise
  const a1 = io.transfer(a, 1, async () => { order.push("a1") })
  const a2 = io.transfer(a, 1, async () => { order.push("a2") })
  const b1 = io.transfer(b, 1, async () => { order.push("b1") })
  const c1 = io.transfer(c, 1, async () => { order.push("c1") })
  try { assert.equal(await io.observe(b, async () => "observed"), "observed") }
  finally { held.release() }
  await Promise.all([first, a1, a2, b1, c1])
  assert.deepEqual(order, ["a1", "b1", "c1", "a2"])
})

test("file I/O reserves a large waiting allocation and releases capacity on failure", async () => {
  const io = new FileIo({ transfers: 3, bytes: 10 })
  const held = gate(), began = gate()
  const active = io.transfer({}, 6, async () => { began.release(); await held.promise })
  await began.promise
  const order: string[] = []
  const large = io.transfer({}, 8, async () => { order.push("large"); throw new Error("physical failure") })
  const failed = assert.rejects(large, /physical failure/)
  const small = io.transfer({}, 4, async () => { order.push("small") })
  await delay(5)
  assert.deepEqual(order, [], "a small allocation cannot repeatedly bypass a waiting large one")
  held.release()
  await Promise.all([active, failed, small])
  assert.deepEqual(order, ["large", "small"])
  await io.transfer({}, 10, async () => {})
  await assert.rejects(io.transfer({}, 11, async () => {}), /byte bound/)
})

test("file I/O bounds pending owners and bytes, expires before dispatch and never releases active work early", async () => {
  const io = new FileIo({ transfers: 1, bytes: 10, pending: 2, pendingPerOwner: 1, pendingBytes: 8, waitMs: 25 })
  const a = {}, b = {}
  const held = gate(), began = gate()
  const first = io.transfer(a, 1, async () => { began.release(); await held.promise })
  await began.promise
  let calls = 0
  const pending = assert.rejects(io.transfer(b, 8, async () => { calls++ }), /timed out before execution/)
  assert.equal(await io.observe({}, async () => "available"), "available", "bulk queue saturation leaves observation admission room")
  await assert.rejects(io.transfer(b, 0, async () => {}), /queue exceeds/)
  await assert.rejects(io.transfer({}, 1, async () => {}), /queue exceeds/)
  await pending
  assert.equal(calls, 0)
  const later = assert.rejects(io.transfer({}, 1, async () => { calls++ }), /timed out before execution/)
  await later
  held.release()
  await first
  assert.equal(calls, 0, "active completion, not the admission timer, releases the slot")
  await io.transfer({}, 8, async () => {})
})

test("an expired file request cannot run when the timer callback is delayed", async t => {
  let now = 0
  t.mock.method(performance, "now", () => now)
  const io = new FileIo({ transfers: 1, waitMs: 1000 })
  const held = gate(), began = gate()
  const active = io.transfer({}, 1, async () => { began.release(); await held.promise })
  await began.promise
  let called = false
  const pending = assert.rejects(io.transfer({}, 1, async () => { called = true }), /timed out before execution/)
  now = 2000
  held.release()
  await Promise.all([active, pending])
  assert.equal(called, false)
})
