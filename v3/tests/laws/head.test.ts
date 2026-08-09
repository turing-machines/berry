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
