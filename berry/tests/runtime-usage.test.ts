import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import test from "node:test"
import { RuntimeUsage } from "../adapters/resources/runtime-usage.ts"

test("executor observations measure a blocked event loop and reset interval counters", async () => {
  const usage = new RuntimeUsage()
  try {
    const empty = usage.sample()
    assert.equal(empty.eventLoopSamples, 0)
    assert.equal(empty.eventLoopP99Ms, 0)
    await delay(60)
    const until = performance.now() + 100
    while (performance.now() < until) { /* Controlled CPU work, not production polling. */ }
    await delay(30)
    const sample = usage.sample()
    assert.equal(sample.pid, process.pid)
    assert.ok(sample.eventLoopSamples > 0)
    assert.ok(sample.eventLoopMaxMs >= 80, "a synchronous stall is visible to the executor owner")
    assert.ok(sample.cpuMs > 0)
    assert.ok(sample.rssBytes > 0 && sample.heapUsedBytes > 0)
    assert.ok(sample.eventLoopUtilization >= 0 && sample.eventLoopUtilization <= 1)
    assert.ok(Object.values(sample).every(Number.isFinite))
    const reset = usage.sample()
    assert.equal(reset.eventLoopSamples, 0)
    assert.equal(reset.eventLoopMaxMs, 0)
    assert.ok(reset.intervalMs < sample.intervalMs)
  } finally { usage.close() }
  usage.close()
  assert.throws(() => usage.sample(), /closed/)
})
