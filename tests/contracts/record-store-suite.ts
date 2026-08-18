import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { BLOB_TYPE, Block, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, processIdFor, mapKeyFrom, toolNameFrom } from "../../core/names.ts"
import { foldMap } from "../../core/store.ts"
import type { HeadChange } from "../../core/store-model.ts"
import { isFault } from "../../core/fault.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

export type StoreRig = Readonly<{
  records: RecordStore
  blobs: BlobStore
  /** Reopen from the same durable state (file adapters); undefined for memory. */
  reopen?: () => Promise<RecordStore>
  close: () => Promise<void>
}>

export type StoreFactory = () => Promise<StoreRig>

const provenance = { kind: "machine", data: null }

const msg = (payload: JsonValue, parents: readonly BlockId[]): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const user = (text: string, parents: readonly BlockId[] = []): Block =>
  msg({ role: "user", parts: [{ kind: "text", text }] }, parents)

const createHead = (name: string, tip: BlockId): HeadChange => ({
  name: headNameFrom(name),
  expect: null,
  tip,
  epoch: 0,
  status: "open",
  dequeued: 0,
  enqueued: [],
})

export const runRecordStoreSuite = (adapter: string, factory: StoreFactory): void => {
  const withRig = async (run: (rig: StoreRig) => Promise<void>): Promise<void> => {
    const rig = await factory()
    try {
      await run(rig)
    } finally {
      await rig.close()
    }
  }

  test(`${adapter}: §5.1 a failing commit has no partial effect`, () =>
    withRig(async ({ records }) => {
      const good = user("good")
      const orphanParent = user("never-committed")
      const bad = user("bad", [orphanParent.id])
      await assert.rejects(
        records.commit({ blocks: [good, bad], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "graph_parent_unknown",
      )
      const at = await records.snapshot()
      assert.equal(at.block(good.id), undefined)
    }))

  test(`${adapter}: §5.2 one composed HeadChange per Head — a commit repeating a head refuses whole, never an implicit mutation order`, () =>
    withRig(async ({ records }) => {
      const root = user("root")
      const next = user("next", [root.id])
      await assert.rejects(
        records.commit({
          blocks: [root, next],
          headChanges: [createHead("twice", root.id), { ...createHead("twice", next.id), expect: { tip: root.id, epoch: 0 } }],
        }),
        (e: unknown) => isFault(e) && e.fault.code === "commit_head_repeated",
        "two changes for one head in one commit is an implicit order — refused whole",
      )
      const at = await records.snapshot()
      assert.equal(at.head(headNameFrom("twice")), undefined, "the refusal applied nothing")
    }))

  test(`${adapter}: §4.7 an admission refusal names the block it refused — a retired-vocabulary store record convicts its block, not the whole closure`, () =>
    withRig(async ({ records }) => {
      const root = user("root")
      const call = msg({ role: "tool_call", tool: "sys_store", input: {}, targets: {} }, [root.id])
      const result = msg(
        { role: "tool_result", call: call.id, status: "ok", store: { key: "tools/search", at: { block: root.id } } },
        [call.id],
      )
      await assert.rejects(
        records.commit({ blocks: [root, call, result], headChanges: [] }),
        (e: unknown) =>
          isFault(e) &&
          e.fault.code === "store_record_invalid" &&
          isJsonObject(e.fault.detail as JsonValue) &&
          (e.fault.detail as { block?: unknown })["block"] === result.id,
      )
    }))

  test(`${adapter}: §5.3 re-admission is idempotent and creates no second occurrence`, () =>
    withRig(async ({ records }) => {
      const block = user("twice")
      await records.commit({ blocks: [block, block], headChanges: [] })
      await records.commit({ blocks: [block], headChanges: [] })
      const at = await records.snapshot()
      assert.equal(at.block(block.id)?.id, block.id)
    }))

  test(`${adapter}: §5.4 a snapshot is one complete commit boundary`, () =>
    withRig(async ({ records }) => {
      const first = user("first")
      await records.commit({ blocks: [first], headChanges: [] })
      const before = await records.snapshot()
      const second = user("second")
      await records.commit({ blocks: [second], headChanges: [] })
      assert.equal(before.block(second.id), undefined)
      assert.equal((await records.snapshot()).block(second.id)?.id, second.id)
    }))

  test(`${adapter}: §5.7 a result must find its call on the first-parent path`, () =>
    withRig(async ({ records }) => {
      const root = user("no-call")
      const call = msg({ role: "tool_call", tool: "search", input: {}, targets: {} }, [root.id])
      const stray = msg({ role: "tool_result", call: call.id, status: "ok" }, [root.id, call.id])
      await assert.rejects(
        records.commit({ blocks: [root, call, stray], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "tool_result_call_unreachable",
      )
    }))

  test(`${adapter}: §5.7/§14.15 the store rejects a second result for one call`, () =>
    withRig(async ({ records }) => {
      const root = user("second-result")
      const call = msg({ role: "tool_call", tool: "search", input: {}, targets: {} }, [root.id])
      const first = msg({ role: "tool_result", call: call.id, status: "ok" }, [call.id])
      const second = msg({ role: "tool_result", call: call.id, status: "ok" }, [first.id, call.id])
      await assert.rejects(
        records.commit({ blocks: [root, call, first, second], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "tool_result_second",
      )
    }))

  test(`${adapter}: §5.7 a process block's first parent is its decoded launch call`, () =>
    withRig(async ({ records }) => {
      const root = user("proc-root")
      const call = msg({ role: "tool_call", tool: "sys_spawn", input: {}, targets: {} }, [root.id])
      const pid = processIdFor(headNameFrom("main"), call.id)
      const lawful = Block.create({ type: PROCESS_TYPE, payload: { process: pid, event: "lost" }, provenance, parents: [call.id] })
      await records.commit({ blocks: [root, call, lawful], headChanges: [] })
      const strayPid = processIdFor(headNameFrom("main"), root.id)
      const stray = Block.create({ type: PROCESS_TYPE, payload: { process: strayPid, event: "lost" }, provenance, parents: [call.id] })
      await assert.rejects(
        records.commit({ blocks: [stray], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "process_parent_invalid",
      )
    }))

  test(`${adapter}: §6.3 the persisted fence: a CAS mismatch applies nothing`, () =>
    withRig(async ({ records }) => {
      const root = user("fence")
      const next = user("fence-next", [root.id])
      await records.commit({ blocks: [root], headChanges: [createHead("main", root.id)] })
      const advance: HeadChange = {
        name: headNameFrom("main"),
        expect: { tip: root.id, epoch: 0 },
        tip: next.id,
        epoch: 1,
        status: "open",
        dequeued: 0,
        enqueued: [],
      }
      await records.commit({ blocks: [next], headChanges: [advance] })
      await assert.rejects(
        records.commit({ blocks: [], headChanges: [advance] }),
        // the fault SHAPE is cross-layer protocol (ports/record-store.ts):
        // detail.head names the lost Head — dispatch and recovery
        // distinguish their own lost fence from a foreign one by it
        (e: unknown) =>
          isFault(e) &&
          e.fault.code === "head_fence_lost" &&
          isJsonObject(e.fault.detail as JsonValue) &&
          (e.fault.detail as { head?: unknown })["head"] === "main",
      )
      const at = await records.snapshot()
      assert.equal(at.head(headNameFrom("main"))?.tip, next.id)
    }))

  test(`${adapter}: §4.1 the line never severs — an advance whose tip does not first-parent-chain to the expected tip refuses`, () =>
    withRig(async ({ records }) => {
      // Every fold (§8.4 store, §6.7 last word, §9.4 window, §5.7 result
      // claim) walks the first-parent chain; before this gate a producer
      // bug could sever the line silently and every derived reading
      // would truncate without a fault.
      const root = user("line")
      const stray = user("off-line") // committed, but no chain to root
      await records.commit({ blocks: [root, stray], headChanges: [createHead("main", root.id)] })
      const severed: HeadChange = {
        name: headNameFrom("main"),
        expect: { tip: root.id, epoch: 0 },
        tip: stray.id,
        epoch: 1,
        status: "open",
        dequeued: 0,
        enqueued: [],
      }
      await assert.rejects(
        records.commit({ blocks: [], headChanges: [severed] }),
        (e: unknown) => isFault(e) && e.fault.code === "head_advance_disconnected",
      )
      // the lawful shape passes: a multi-block segment chaining to the tip
      const a = user("a", [root.id])
      const b = user("b", [a.id])
      await records.commit({
        blocks: [a, b],
        headChanges: [
          { name: headNameFrom("main"), expect: { tip: root.id, epoch: 0 }, tip: b.id, epoch: 1, status: "open", dequeued: 0, enqueued: [] },
        ],
      })
      const at = await records.snapshot()
      assert.equal(at.head(headNameFrom("main"))?.tip, b.id)
    }))

  test(`${adapter}: §6.6 head names are never reused, even after close`, () =>
    withRig(async ({ records }) => {
      const root = user("reuse")
      await records.commit({ blocks: [root], headChanges: [createHead("once", root.id)] })
      const close: HeadChange = {
        name: headNameFrom("once"),
        expect: { tip: root.id, epoch: 0 },
        tip: root.id,
        epoch: 1,
        status: "closed",
        dequeued: 0,
        enqueued: [],
      }
      await records.commit({ blocks: [], headChanges: [close] })
      await assert.rejects(
        records.commit({ blocks: [], headChanges: [createHead("once", root.id)] }),
        (e: unknown) => isFault(e) && e.fault.code === "head_name_reused",
      )
    }))

  test(`${adapter}: §6.5 a queued input can never dangle; §6.3 dequeue drops only the prefix`, () =>
    withRig(async ({ records }) => {
      const root = user("queue")
      const a = user("queue-a")
      const b = user("queue-b")
      await records.commit({ blocks: [root], headChanges: [createHead("main", root.id)] })
      const ghost = user("ghost")
      await assert.rejects(
        records.commit({
          blocks: [],
          headChanges: [{ name: headNameFrom("main"), expect: { tip: root.id, epoch: 0 }, tip: root.id, epoch: 0, status: "open", dequeued: 0, enqueued: [ghost.id] }],
        }),
        (e: unknown) => isFault(e) && e.fault.code === "head_enqueue_dangling",
      )
      await records.commit({
        blocks: [a, b],
        headChanges: [{ name: headNameFrom("main"), expect: { tip: root.id, epoch: 0 }, tip: root.id, epoch: 0, status: "open", dequeued: 0, enqueued: [a.id, b.id] }],
      })
      const tip = user("advanced", [root.id])
      await records.commit({
        blocks: [tip],
        headChanges: [{ name: headNameFrom("main"), expect: { tip: root.id, epoch: 0 }, tip: tip.id, epoch: 1, status: "open", dequeued: 1, enqueued: [] }],
      })
      const at = await records.snapshot()
      assert.deepEqual(at.head(headNameFrom("main"))?.inputQueue, [b.id])
    }))

  test(`${adapter}: §6.1 a captured HeadState is frozen — record-side immutability is enforced, not convention`, () =>
    withRig(async ({ records }) => {
      const root = user("frozen")
      const queued = user("frozen-queued")
      await records.commit({
        blocks: [root, queued],
        headChanges: [{ ...createHead("main", root.id), enqueued: [queued.id] }],
      })
      const state = (await records.snapshot()).head(headNameFrom("main"))
      assert.ok(state !== undefined)
      assert.ok(Object.isFrozen(state))
      assert.ok(Object.isFrozen(state.inputQueue))
      assert.throws(() => {
        ;(state as { epoch: number }).epoch = 99
      }, TypeError)
      assert.throws(() => {
        ;(state.inputQueue as unknown as string[]).push("mutation")
      }, TypeError)
    }))

  test(`${adapter}: §5.12 a snapshot yields heads in canonical name order for boot and recovery`, () =>
    withRig(async ({ records }) => {
      const root = user("order")
      await records.commit({
        blocks: [root],
        headChanges: [createHead("zulu", root.id)],
      })
      await records.commit({ blocks: [], headChanges: [createHead("alpha", root.id)] })
      const names = (await records.snapshot()).headsInNameOrder().map((head) => head.name as string)
      assert.deepEqual(names, ["alpha", "zulu"])
    }))

  test(`${adapter}: §5.9/§3.7 a descriptor commits only over durable, matching bytes`, () =>
    withRig(async ({ records, blobs }) => {
      const bytes = new TextEncoder().encode("payload bytes")
      const blob = await blobs.put(bytes)
      const good = Block.create({
        type: BLOB_TYPE,
        payload: { blob, mediaType: "text/plain", size: bytes.byteLength },
        provenance,
        parents: [],
      })
      await records.commit({ blocks: [good], headChanges: [] })
      const wrong = Block.create({
        type: BLOB_TYPE,
        payload: { blob, mediaType: "text/plain", size: bytes.byteLength + 1 },
        provenance,
        parents: [],
      })
      await assert.rejects(
        records.commit({ blocks: [wrong], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "blob_size_mismatch",
      )
      const dangling = Block.create({
        type: BLOB_TYPE,
        payload: { blob: "sha256:" + "0".repeat(64), mediaType: "text/plain", size: 1 },
        provenance,
        parents: [],
      })
      await assert.rejects(
        records.commit({ blocks: [dangling], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "blob_bytes_missing",
      )
    }))

  test(`${adapter}: §6.7 a closed head admits no change at the store floor — no advance, arrival or reopen`, () =>
    withRig(async ({ records }) => {
      const root = user("closed-floor")
      await records.commit({ blocks: [root], headChanges: [createHead("done", root.id)] })
      await records.commit({
        blocks: [],
        headChanges: [
          { name: headNameFrom("done"), expect: { tip: root.id, epoch: 0 }, tip: root.id, epoch: 1, status: "closed", dequeued: 0, enqueued: [] },
        ],
      })
      // CAS-consistent, yet unlawful: only the Head aggregate guarded this
      // once — any future composer could reopen a closed head
      const arrival = user("late")
      const reopen: HeadChange = {
        name: headNameFrom("done"),
        expect: { tip: root.id, epoch: 1 },
        tip: root.id,
        epoch: 2,
        status: "open",
        dequeued: 0,
        enqueued: [arrival.id],
      }
      await assert.rejects(
        records.commit({ blocks: [arrival], headChanges: [reopen] }),
        (e: unknown) => isFault(e) && e.fault.code === "head_closed",
      )
      const at = await records.snapshot()
      const head = at.head(headNameFrom("done"))
      assert.equal(head?.status, "closed")
      assert.equal(head?.epoch, 1)
      assert.deepEqual(head?.inputQueue, [])
      assert.equal(at.block(arrival.id), undefined) // atomically: the commit applied nothing
    }))

  test(`${adapter}: §5.8 everything derived is rebuilt from the log alone`, () =>
    withRig(async (rig) => {
      if (rig.reopen === undefined) return
      const root = user("durable-root")
      const call = msg({ role: "tool_call", tool: "sys_store", input: { key: "code/durable" }, targets: { block: root.id } }, [root.id])
      const result = msg(
        { role: "tool_result", call: call.id, status: "ok", store: { key: "code/durable", block: root.id } },
        [call.id, root.id],
      )
      await rig.records.commit({ blocks: [root, call, result], headChanges: [createHead("main", result.id)] })
      const reopened = await rig.reopen()
      const at = await reopened.snapshot()
      assert.equal(at.block(result.id)?.id, result.id)
      const entry = foldMap((id) => at.block(id), at.head(headNameFrom("main"))!.tip).get(mapKeyFrom("code/durable"))
      assert.deepEqual(entry, { key: "code/durable", block: root.id, result: result.id })
      assert.equal(at.head(headNameFrom("main"))?.tip, result.id)
    }))

  test(`${adapter}: §5.8 THE FOLD RESTORES THE MACHINE BIT-FOR-BIT — every head, tip, epoch, status and queue`, () =>
    withRig(async (rig) => {
      if (rig.reopen === undefined) return
      // A machine mid-life: two open heads (one with queued inputs and a
      // bumped epoch), one closed head. The record is the only truth —
      // wiping every materialization and refolding must answer the SAME
      // machine, not a similar one.
      const root = user("identity")
      const letter = user("queued letter")
      const second = user("second letter")
      await rig.records.commit({
        blocks: [root, letter, second],
        headChanges: [createHead("main", root.id), createHead("worker", root.id), createHead("done", root.id)],
      })
      const enqueue = (name: string, epoch: number, ids: readonly BlockId[]): HeadChange => ({
        name: headNameFrom(name),
        expect: { tip: root.id, epoch },
        tip: root.id,
        epoch: epoch + 1,
        status: "open",
        dequeued: 0,
        enqueued: [...ids],
      })
      await rig.records.commit({ blocks: [], headChanges: [enqueue("main", 0, [letter.id])] })
      await rig.records.commit({ blocks: [], headChanges: [enqueue("main", 1, [second.id])] })
      const close: HeadChange = {
        name: headNameFrom("done"),
        expect: { tip: root.id, epoch: 0 },
        tip: root.id,
        epoch: 1,
        status: "closed",
        dequeued: 0,
        enqueued: [],
      }
      await rig.records.commit({ blocks: [], headChanges: [close] })
      const before = await rig.records.snapshot()
      const reopened = await rig.reopen()
      const after = await reopened.snapshot()
      assert.deepEqual(after.headsInNameOrder(), before.headsInNameOrder())
      for (const head of before.headsInNameOrder()) {
        assert.deepEqual(after.head(head.name), head)
      }
    }))
}
