import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import type { HeadState } from "../../core/head.ts"
import { isFault } from "../../core/fault.ts"
import { Head } from "../../machine/head.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const main = headNameFrom("main")

const rig = async () => {
  const records = new MemoryRecords(new MemoryBlobs())
  const root = msg({ role: "user", parts: [] })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const state = async (): Promise<HeadState> => {
    const head = (await records.snapshot()).head(main)
    assert.ok(head !== undefined)
    return head
  }
  return { records, root, state }
}

test("§6.3 advancement is CAS on tip and epoch and dequeues only the captured prefix", async () => {
  const { records, root, state } = await rig()
  const a = msg({ role: "user", parts: [{ kind: "text", text: "a" }] })
  const b = msg({ role: "user", parts: [{ kind: "text", text: "b" }] })
  await records.commit({ blocks: [a, b], headChanges: [new Head(await state()).enqueue([a.id, b.id])] })
  const captured = await state()
  const tip = msg({ role: "assistant", parts: [] }, [root.id])
  await records.commit({ blocks: [tip], headChanges: [new Head(captured).advance(tip.id, 1)] })
  const after = await state()
  assert.equal(after.tip, tip.id)
  assert.equal(after.epoch, captured.epoch + 1)
  assert.deepEqual(after.inputQueue, [b.id])
})

test("§6.4 the persisted CAS is the correctness fence: a stale composer applies nothing", async () => {
  const { records, root, state } = await rig()
  const captured = new Head(await state())
  const other = new Head(await state())
  const tip1 = msg({ role: "assistant", parts: [{ kind: "text", text: "1" }] }, [root.id])
  await records.commit({ blocks: [tip1], headChanges: [captured.advance(tip1.id, 0)] })
  const tip2 = msg({ role: "assistant", parts: [{ kind: "text", text: "2" }] }, [root.id])
  await assert.rejects(
    records.commit({ blocks: [tip2], headChanges: [other.advance(tip2.id, 0)] }),
    (e: unknown) => isFault(e) && e.fault.code === "head_fence_lost",
  )
  assert.equal((await state()).tip, tip1.id)
})

test("§7.7 interrupt increments the epoch and enqueues its cause atomically with the fence", async () => {
  const { records, root, state } = await rig()
  const running = new Head(await state())
  const cause = msg({ role: "user", parts: [{ kind: "text", text: "stop" }] })
  await records.commit({ blocks: [cause], headChanges: [new Head(await state()).interrupt(cause.id)] })
  const after = await state()
  assert.equal(after.epoch, 1)
  assert.equal(after.tip, root.id)
  assert.deepEqual(after.inputQueue, [cause.id])
  const late = msg({ role: "assistant", parts: [] }, [root.id])
  await assert.rejects(
    records.commit({ blocks: [late], headChanges: [running.advance(late.id, 0)] }),
    (e: unknown) => isFault(e) && e.fault.code === "head_fence_lost",
  )
})

test("§7.7 a bare interrupt flushes the whole queue in its own fence commit; a caused one keeps it", async () => {
  const { records, root, state } = await rig()
  const early = msg({ role: "user", parts: [{ kind: "text", text: "early" }] })
  await records.commit({ blocks: [early], headChanges: [new Head(await state()).enqueue([early.id])] })
  // a caused interrupt is a drive gesture: the debt stands, the cause joins it
  const cause = msg({ role: "user", parts: [{ kind: "text", text: "meanwhile" }] })
  await records.commit({ blocks: [cause], headChanges: [new Head(await state()).interrupt(cause.id)] })
  assert.deepEqual((await state()).inputQueue, [early.id, cause.id])
  // a bare interrupt is the cancel: the WHOLE debt dies with the fence,
  // and the flushed blocks stay readable in the store, never processed
  await records.commit({ blocks: [], headChanges: [new Head(await state()).interrupt()] })
  const flushed = await state()
  assert.deepEqual(flushed.inputQueue, [])
  assert.equal(flushed.epoch, 2)
  assert.equal(flushed.tip, root.id)
  assert.ok((await records.snapshot()).block(early.id) !== undefined)
})

test("§6.7 close increments the epoch and keeps queued inputs readable, never processed", async () => {
  const { records, state } = await rig()
  const pending = msg({ role: "user", parts: [{ kind: "text", text: "late" }] })
  await records.commit({ blocks: [pending], headChanges: [new Head(await state()).enqueue([pending.id])] })
  const open = await state()
  await records.commit({ blocks: [], headChanges: [new Head(open).advance(open.tip, 0, [], true)] })
  const closed = await state()
  assert.equal(closed.status, "closed")
  assert.equal(closed.epoch, 1)
  assert.deepEqual(closed.inputQueue, [pending.id])
})

test("§7.1 a closed target faults — input is never silently dropped", async () => {
  const { records, root, state } = await rig()
  const open = await state()
  await records.commit({ blocks: [], headChanges: [new Head(open).advance(open.tip, 0, [], true)] })
  const closed = new Head(await state())
  assert.throws(() => closed.enqueue([root.id]), (e: unknown) => isFault(e) && e.fault.code === "head_closed")
  assert.throws(() => closed.advance(root.id, 0), (e: unknown) => isFault(e) && e.fault.code === "head_closed")
})

test("§6.5 enqueue changes neither the captured tip nor the epoch", async () => {
  const { records, root, state } = await rig()
  const note = msg({ role: "user", parts: [{ kind: "text", text: "note" }] })
  const change = new Head(await state()).enqueue([note.id])
  assert.equal(change.tip, root.id)
  assert.equal(change.epoch, 0)
  await records.commit({ blocks: [note], headChanges: [change] })
})

test("§6.2 a transition faults before epoch overflow", async () => {
  const state: HeadState = {
    name: main,
    tip: msg({ role: "user", parts: [] }).id,
    epoch: Number.MAX_SAFE_INTEGER,
    status: "open",
    inputQueue: [],
  }
  assert.throws(
    () => new Head(state).advance(state.tip, 0, [], true),
    (e: unknown) => isFault(e) && e.fault.code === "head_epoch_overflow",
  )
})
