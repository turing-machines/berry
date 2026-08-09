import assert from "node:assert/strict"
import test from "node:test"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import { HeadRuntime } from "../../machine/head-runtime.ts"

const MAIN = headNameFrom("main")
const TIP = "sha256:0000000000000000000000000000000000000000000000000000000000000000" as BlockId

const live = (): HeadRuntime => new HeadRuntime(MAIN)

test("a Head says nothing until it is woken", () => {
  assert.deepEqual(live().activity(), { busy: false })
})

test("a marked Head is busy before any pass reports anything", () => {
  const runtime = live()
  runtime.mark()
  assert.deepEqual(runtime.activity(), { busy: true })
  // The mark is TAKEN by the pass that runs for it; a second claim finds
  // nothing, which is what ends the pump loop.
  assert.equal(runtime.claim(), true)
  assert.equal(runtime.claim(), false)
})

test("the preview survives every status but its own retirement", () => {
  const runtime = live()
  runtime.mark()
  runtime.begin()
  runtime.report({ kind: "text", head: MAIN, delta: "Hi" })
  // The signal that a thinking stretch ENDED arrives after the first word
  // was already written; a register cleared on it loses exactly that word.
  runtime.report({ kind: "status", head: MAIN, status: "generating" })
  runtime.report({ kind: "text", head: MAIN, delta: " there" })
  assert.equal(runtime.activity().streamed, "Hi there")
  // The durable copy exists: the preview has nothing left to add.
  runtime.report({ kind: "committed", head: MAIN, tip: TIP })
  assert.equal(runtime.activity().streamed, undefined)
})

test("a new pass streams into a clean preview", () => {
  const runtime = live()
  runtime.mark()
  runtime.begin()
  runtime.report({ kind: "text", head: MAIN, delta: "first pass" })
  runtime.report({ kind: "status", head: MAIN, status: "generating", thought: 40, produced: 10 })
  // The boundary belongs to the scheduler, not to a report from the Step:
  // a pass that ended without one must not bleed its words into the next.
  runtime.mark()
  runtime.begin()
  assert.deepEqual(runtime.activity(), { busy: true, phase: "generating" })
  runtime.report({ kind: "text", head: MAIN, delta: "second" })
  assert.equal(runtime.activity().streamed, "second")
})

test("the registers never outlive their loop, whatever ended it", () => {
  const runtime = live()
  runtime.mark()
  runtime.claim()
  runtime.hold(Promise.resolve())
  runtime.begin()
  runtime.report({ kind: "status", head: MAIN, status: "tool", tool: "bash" })
  runtime.report({ kind: "text", head: MAIN, delta: "half a sentence" })
  // A loop that DIED reports no idle status: the scheduler's own cleanup
  // is the only thing standing between a crash and a surface showing a
  // dead pass's tool forever.
  runtime.end()
  runtime.release()
  runtime.clear()
  assert.deepEqual(runtime.activity(), { busy: false })
  runtime.mark()
  assert.deepEqual(runtime.activity(), { busy: true })
})

test("thought and produced are reported, and zero is not a report", () => {
  const runtime = live()
  runtime.mark()
  runtime.begin()
  runtime.report({ kind: "status", head: MAIN, status: "thinking", thought: 0 })
  assert.deepEqual(runtime.activity(), { busy: true, phase: "thinking" })
  runtime.report({ kind: "status", head: MAIN, status: "thinking", thought: 128 })
  assert.equal(runtime.activity().thought, 128)
  runtime.report({ kind: "status", head: MAIN, status: "generating", produced: 64 })
  assert.equal(runtime.activity().produced, 64)
  // An idle report retires the whole set at once.
  runtime.report({ kind: "status", head: MAIN, status: "idle" })
  assert.deepEqual(runtime.activity(), { busy: true })
})

test("the fence reaches the running pass, and only the running one", () => {
  const runtime = live()
  let aborted = 0
  runtime.abort() // nothing is running: an interrupt over a quiet Head is lawful
  const signal = runtime.begin()
  signal.addEventListener("abort", () => void (aborted += 1))
  runtime.abort()
  assert.equal(signal.aborted, true)
  assert.equal(aborted, 1)
  // A fence closed with its pass cannot be tripped by a later interrupt.
  runtime.end()
  runtime.abort()
  assert.equal(aborted, 1)
})

test("the ladder doubles while failures continue and stops at the wall", () => {
  const runtime = live()
  assert.equal(runtime.nextDelay(2000, 60_000), 2000)
  runtime.arm(2000, true, () => undefined)
  assert.equal(runtime.nextDelay(2000, 60_000), 4000)
  runtime.arm(4000, true, () => undefined)
  assert.equal(runtime.nextDelay(2000, 60_000), 8000)
  runtime.arm(59_000, true, () => undefined)
  // A broken provider costs a slow retry, never an unbounded one.
  assert.equal(runtime.nextDelay(2000, 60_000), 60_000)
  runtime.disarm()
})

test("the debt outlives the attempt, and only a settled Step clears it", () => {
  const runtime = live()
  assert.equal(runtime.owed, false)
  runtime.arm(2000, true, () => undefined)
  // A retry starts a FRESH pump loop, so the reason the machine came back
  // cannot live in that loop's own variables — a live tape lost a whole
  // task to exactly that gap.
  assert.equal(runtime.owed, true)
  runtime.settled()
  assert.equal(runtime.owed, false)
  assert.equal(runtime.nextDelay(2000, 60_000), 2000)
})

test("an armed rung fires once and keeps the ladder standing", async () => {
  const runtime = live()
  let fired = 0
  runtime.arm(1, true, () => void (fired += 1))
  // Re-arming replaces the pending rung instead of stacking a second one.
  runtime.arm(1, true, () => void (fired += 1))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(fired, 1)
  // The delay survives its own firing: the ladder is still climbing.
  assert.equal(runtime.owed, true)
  assert.equal(runtime.nextDelay(2000, 60_000), 2)
})

test("a Head is spent only when nothing runs, nothing is marked and nothing is owed", () => {
  const runtime = live()
  assert.equal(runtime.isSpent, true)
  runtime.mark()
  assert.equal(runtime.isSpent, false)
  runtime.claim()
  runtime.hold(Promise.resolve())
  assert.equal(runtime.isSpent, false)
  runtime.release()
  runtime.arm(60_000, true, () => undefined)
  // A Head owed a retry is never forgotten: the debt is the whole reason
  // the machine will come back for it.
  assert.equal(runtime.isSpent, false)
  runtime.settled()
  assert.equal(runtime.isSpent, true)
})
