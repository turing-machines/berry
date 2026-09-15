import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { LiveIngress } from "../adapters/models/live-ingress.ts"

test("live replies wait for accepted speech and an acceptance failure fences later events", async () => {
  let release!: () => void
  const accepted = new Promise<void>(resolve => { release = resolve })
  const delivered: string[] = [], faults: Error[] = []
  const queue = new LiveIngress(error => faults.push(error))
  queue.push(10, async () => { await accepted; delivered.push("speech") })
  queue.push(10, async () => { delivered.push("reply") })
  await tick()
  assert.deepEqual([...delivered], [])
  release()
  await tick()
  assert.deepEqual([...delivered], ["speech", "reply"])
  queue.push(10, async () => { throw new Error("acceptance failed") })
  queue.push(10, async () => { delivered.push("must not run") })
  await tick()
  queue.push(10, async () => { delivered.push("also fenced") })
  await tick()
  assert.deepEqual(delivered, ["speech", "reply"])
  assert.deepEqual(faults.map(error => error.message), ["acceptance failed"])
})

test("live ingress bounds both pending event count and retained bytes and reports failure once", async () => {
  for (const mode of ["count", "bytes"] as const) {
    let reject!: (error: Error) => void
    const stalled = new Promise<void>((_, fail) => { reject = fail })
    const faults: Error[] = []
    const queue = new LiveIngress(error => faults.push(error))
    queue.push(1, () => stalled)
    await tick()
    let dispatched = 0
    if (mode === "count") for (let i = 0; i < 128; i++) queue.push(1, async () => { dispatched++ })
    else queue.push(8 * 1024 * 1024, async () => { dispatched++ })
    assert.equal(faults.length, 1)
    reject(new Error("late failure of active acceptance"))
    await tick()
    assert.equal(dispatched, 0)
    assert.equal(faults.length, 1)
    assert.match(faults[0]!.message, /capacity/)
  }
})
