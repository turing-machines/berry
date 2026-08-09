import { test } from "node:test"
import assert from "node:assert/strict"
import { isFault } from "../../core/fault.ts"
import { blockIdFor } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import { advanceHead, closeHead, createHeadState, enqueueHead, interruptHead } from "../../core/head.ts"

const id = (n: number) =>
  blockIdFor({ type: "message", payload: { role: "user", parts: [], n }, provenance: { kind: "t", data: null }, parents: [] })

test("advancement is compare-and-set over tip and epoch and removes only the captured prefix", () => {
  let head = createHeadState(headNameFrom("main"), id(0))
  head = enqueueHead(head, id(1))
  head = enqueueHead(head, id(2))
  head = enqueueHead(head, id(3))

  const advanced = advanceHead(head, { expectedTip: id(0), expectedEpoch: 0, nextTip: id(4), dequeueCount: 2 })
  assert.equal(advanced.tip, id(4))
  assert.deepEqual(advanced.inputQueue, [id(3)])
  assert.equal(advanced.epoch, 0)

  assert.throws(
    () => advanceHead(advanced, { expectedTip: id(0), expectedEpoch: 0, nextTip: id(5), dequeueCount: 0 }),
    (e: unknown) => isFault(e) && e.fault.code === "head_conflict",
  )
})

test("interrupt increments epoch so stale completion can no longer advance", () => {
  let head = createHeadState(headNameFrom("main"), id(0))
  head = interruptHead(head)
  assert.equal(head.epoch, 1)
  assert.throws(
    () => advanceHead(head, { expectedTip: id(0), expectedEpoch: 0, nextTip: id(1), dequeueCount: 0 }),
    (e: unknown) => isFault(e) && e.fault.code === "head_conflict",
  )
})

test("closing prevents advancement and enqueue but keeps queued inputs readable", () => {
  let head = createHeadState(headNameFrom("main"), id(0))
  head = enqueueHead(head, id(1))
  head = closeHead(head)
  assert.equal(head.status, "closed")
  assert.deepEqual(head.inputQueue, [id(1)])
  assert.throws(() => enqueueHead(head, id(2)), (e: unknown) => isFault(e) && e.fault.code === "head_closed")
  assert.throws(
    () => advanceHead(head, { expectedTip: id(0), expectedEpoch: head.epoch, nextTip: id(2), dequeueCount: 0 }),
    (e: unknown) => isFault(e) && e.fault.code === "head_closed",
  )
  assert.throws(() => closeHead(head), (e: unknown) => isFault(e) && e.fault.code === "head_closed")
})

test("dequeue beyond the captured queue faults instead of silently clamping", () => {
  const head = createHeadState(headNameFrom("main"), id(0))
  assert.throws(
    () => advanceHead(head, { expectedTip: id(0), expectedEpoch: 0, nextTip: id(1), dequeueCount: 1 }),
    (e: unknown) => isFault(e) && e.fault.code === "head_dequeue_invalid",
  )
})

test("an input identical to one already waiting coalesces; after landing it is a new fact", () => {
  // THE CLASS, off a live tape, twice in one day: the machine's own retry
  // report stood in one window three times — one copy per rung of the same
  // ladder — and a broken page's error storm cost one delivery per render.
  // Each door was growing its own coalescing patch; the law lives in the
  // queue fold instead, once, for every producer. Blocks are
  // content-addressed: identical input IS the same block id.
  const report = "sha256:" + "a".repeat(64)
  const other = "sha256:" + "b".repeat(64)
  let state = createHeadState(headNameFrom("main"), ("sha256:" + "0".repeat(64)) as never)
  state = enqueueHead(state, report as never)
  state = enqueueHead(state, report as never)
  state = enqueueHead(state, other as never)
  state = enqueueHead(state, report as never)
  assert.deepEqual(state.inputQueue, [report, other], "the queue holds one copy of what waits")
  // The copy LANDS: a pass consumed it. The same input arriving after that
  // is a later identical act — a new fact, delivered again.
  state = advanceHead(state, {
    expectedTip: state.tip,
    expectedEpoch: state.epoch,
    nextTip: ("sha256:" + "1".repeat(64)) as never,
    dequeueCount: 2,
  })
  assert.deepEqual(state.inputQueue, [])
  state = enqueueHead(state, report as never)
  assert.deepEqual(state.inputQueue, [report], "after landing, the same words are a new act")
})
