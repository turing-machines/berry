import { test } from "node:test"
import assert from "node:assert/strict"
import { StallGuard } from "../../adapters/llm/stall.ts"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The provider deadline measures SILENCE, not duration. A whole-call
 * deadline created once before the request kills a generation that is
 * streaming perfectly well, and a live tape paid for it: a long card spec
 * never landed and the step read as a provider failure.
 */
test("a stream that keeps arriving is never cut for its length", async () => {
  const guard = new StallGuard(60)
  // Four times the wait, all of it spent producing.
  for (let chunk = 0; chunk < 8; chunk++) {
    await sleep(30)
    guard.refresh()
  }
  assert.equal(guard.stalled, false, "a producing stream must survive any duration")
  assert.equal(guard.signal.aborted, false)
  guard.dispose()
})

test("silence past the wait trips the guard, and only the guard's own trip is a stall", async () => {
  const guard = new StallGuard(40)
  await sleep(120)
  assert.equal(guard.stalled, true)
  assert.equal(guard.signal.aborted, true)
  // A tripped guard stays tripped: a late chunk never revives the call.
  guard.refresh()
  assert.equal(guard.stalled, true)
  guard.dispose()

  // An outer abort is NOT a stall: the two causes are reported apart, or a
  // user interrupt reads as a provider timeout.
  const other = new StallGuard(1000)
  const outer = new AbortController()
  const combined = AbortSignal.any([outer.signal, other.signal])
  outer.abort()
  assert.equal(combined.aborted, true)
  assert.equal(other.stalled, false)
  other.dispose()
})

test("a disposed guard never fires: the timer does not outlive its call", async () => {
  const guard = new StallGuard(30)
  guard.dispose()
  await sleep(90)
  assert.equal(guard.stalled, false)
  assert.equal(guard.signal.aborted, false)
})
