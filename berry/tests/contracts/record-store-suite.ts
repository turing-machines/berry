import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { BLOB_TYPE, Block, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, processIdFor, refNameFrom, toolNameFrom } from "../../core/names.ts"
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

/** A lawful sys_ref chain: root ← call(pin: root) ← ok result carrying the ref. */
const refChain = (name: string, target: Block | null = null) => {
  const root = user(`root-${name}`)
  const pinned = target ?? root
  const call = msg(
    { role: "tool_call", tool: "sys_ref", input: { name }, targets: { address: pinned.id } },
    [root.id, pinned.id],
  )
  const result = msg(
    { role: "tool_result", call: call.id, status: "ok", ref: { name, block: pinned.id } },
    [call.id, pinned.id],
  )
  return { root, pinned, call, result }
}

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
        records.commit({ blocks: [good, bad], applyRefs: [], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "graph_parent_unknown",
      )
      const at = await records.snapshot()
      assert.equal(at.block(good.id), undefined)
    }))

  test(`${adapter}: §4.7/§22 an admission refusal names the block it refused — a retired-vocabulary binding convicts its record, not the whole closure`, () =>
    withRig(async ({ records }) => {
      const root = user("root")
      const call = msg({ role: "tool_call", tool: "sys_bind", input: {}, targets: {} }, [root.id])
      const result = msg(
        { role: "tool_result", call: call.id, status: "ok", binding: { key: "tools/search", at: { block: root.id } } },
        [call.id],
      )
      await assert.rejects(
        records.commit({ blocks: [root, call, result], applyRefs: [], headChanges: [] }),
        (e: unknown) =>
          isFault(e) &&
          e.fault.code === "binding_record_invalid" &&
          isJsonObject(e.fault.detail as JsonValue) &&
          (e.fault.detail as { block?: unknown })["block"] === result.id,
      )
    }))

  test(`${adapter}: §5.3 re-admission is idempotent and creates no second occurrence`, () =>
    withRig(async ({ records }) => {
      const block = user("twice")
      await records.commit({ blocks: [block, block], applyRefs: [], headChanges: [] })
      await records.commit({ blocks: [block], applyRefs: [], headChanges: [] })
      const at = await records.snapshot()
      assert.equal(at.block(block.id)?.id, block.id)
    }))

  test(`${adapter}: §5.4 a snapshot is one complete commit boundary`, () =>
    withRig(async ({ records }) => {
      const first = user("first")
      await records.commit({ blocks: [first], applyRefs: [], headChanges: [] })
      const before = await records.snapshot()
      const second = user("second")
      await records.commit({ blocks: [second], applyRefs: [], headChanges: [] })
      assert.equal(before.block(second.id), undefined)
      assert.equal((await records.snapshot()).block(second.id)?.id, second.id)
    }))

  test(`${adapter}: §5.5 refs move only through applied sys_ref results`, () =>
    withRig(async ({ records }) => {
      const { root, call, result } = refChain("code/search")
      await records.commit({ blocks: [root, call, result], applyRefs: [result.id], headChanges: [] })
      const at = await records.snapshot()
      const state = at.ref(refNameFrom("code/search"))
      assert.deepEqual(state, { name: "code/search", block: root.id, result: result.id })
    }))

  test(`${adapter}: §5.5 a result ID applies at most once`, () =>
    withRig(async ({ records }) => {
      const { root, call, result } = refChain("code/once")
      await records.commit({ blocks: [root, call, result], applyRefs: [result.id], headChanges: [] })
      await assert.rejects(
        records.commit({ blocks: [], applyRefs: [result.id], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "ref_result_reapplied",
      )
    }))

  test(`${adapter}: §5.5 an ordinary result never moves a Ref`, () =>
    withRig(async ({ records }) => {
      const root = user("plain")
      const call = msg({ role: "tool_call", tool: toolNameFrom("search"), input: {}, targets: {} }, [root.id])
      const result = msg({ role: "tool_result", call: call.id, status: "ok", ref: { name: "code/x", block: root.id } }, [call.id, root.id])
      await assert.rejects(
        records.commit({ blocks: [root, call, result], applyRefs: [result.id], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "ref_call_invalid",
      )
    }))

  test(`${adapter}: §8.5 the ref field must match the call's pin`, () =>
    withRig(async ({ records }) => {
      const root = user("pin-root")
      const other = user("pin-other")
      const call = msg({ role: "tool_call", tool: "sys_ref", input: { name: "code/pin" }, targets: { address: root.id } }, [root.id])
      const result = msg(
        { role: "tool_result", call: call.id, status: "ok", ref: { name: "code/pin", block: other.id } },
        [call.id, other.id],
      )
      await assert.rejects(
        records.commit({ blocks: [root, other, call, result], applyRefs: [result.id], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "ref_pin_mismatch",
      )
    }))

  test(`${adapter}: §8.6 clearing removes RefState, never a block`, () =>
    withRig(async ({ records }) => {
      const { root, call, result } = refChain("code/clear")
      await records.commit({ blocks: [root, call, result], applyRefs: [result.id], headChanges: [] })
      const clearCall = msg({ role: "tool_call", tool: "sys_ref", input: { name: "code/clear", address: null }, targets: {} }, [result.id])
      const clearResult = msg(
        { role: "tool_result", call: clearCall.id, status: "ok", ref: { name: "code/clear", block: null } },
        [clearCall.id],
      )
      await records.commit({ blocks: [clearCall, clearResult], applyRefs: [clearResult.id], headChanges: [] })
      const at = await records.snapshot()
      assert.equal(at.ref(refNameFrom("code/clear")), undefined)
      assert.equal(at.block(root.id)?.id, root.id)
    }))

  test(`${adapter}: §5.7 a result must find its call on the first-parent path`, () =>
    withRig(async ({ records }) => {
      const root = user("no-call")
      const call = msg({ role: "tool_call", tool: "search", input: {}, targets: {} }, [root.id])
      const stray = msg({ role: "tool_result", call: call.id, status: "ok" }, [root.id, call.id])
      await assert.rejects(
        records.commit({ blocks: [root, call, stray], applyRefs: [], headChanges: [] }),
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
        records.commit({ blocks: [root, call, first, second], applyRefs: [], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "tool_result_second",
      )
    }))

  test(`${adapter}: §5.7 a process block's first parent is its decoded launch call`, () =>
    withRig(async ({ records }) => {
      const root = user("proc-root")
      const call = msg({ role: "tool_call", tool: "sys_spawn", input: {}, targets: {} }, [root.id])
      const pid = processIdFor(headNameFrom("main"), call.id)
      const lawful = Block.create({ type: PROCESS_TYPE, payload: { process: pid, event: "lost" }, provenance, parents: [call.id] })
      await records.commit({ blocks: [root, call, lawful], applyRefs: [], headChanges: [] })
      const strayPid = processIdFor(headNameFrom("main"), root.id)
      const stray = Block.create({ type: PROCESS_TYPE, payload: { process: strayPid, event: "lost" }, provenance, parents: [call.id] })
      await assert.rejects(
        records.commit({ blocks: [stray], applyRefs: [], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "process_parent_invalid",
      )
    }))

  test(`${adapter}: §6.3 the persisted fence: a CAS mismatch applies nothing`, () =>
    withRig(async ({ records }) => {
      const root = user("fence")
      const next = user("fence-next", [root.id])
      await records.commit({ blocks: [root], applyRefs: [], headChanges: [createHead("main", root.id)] })
      const advance: HeadChange = {
        name: headNameFrom("main"),
        expect: { tip: root.id, epoch: 0 },
        tip: next.id,
        epoch: 1,
        status: "open",
        dequeued: 0,
        enqueued: [],
      }
      await records.commit({ blocks: [next], applyRefs: [], headChanges: [advance] })
      await assert.rejects(
        records.commit({ blocks: [], applyRefs: [], headChanges: [advance] }),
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

  test(`${adapter}: §6.6 head names are never reused, even after close`, () =>
    withRig(async ({ records }) => {
      const root = user("reuse")
      await records.commit({ blocks: [root], applyRefs: [], headChanges: [createHead("once", root.id)] })
      const close: HeadChange = {
        name: headNameFrom("once"),
        expect: { tip: root.id, epoch: 0 },
        tip: root.id,
        epoch: 1,
        status: "closed",
        dequeued: 0,
        enqueued: [],
      }
      await records.commit({ blocks: [], applyRefs: [], headChanges: [close] })
      await assert.rejects(
        records.commit({ blocks: [], applyRefs: [], headChanges: [createHead("once", root.id)] }),
        (e: unknown) => isFault(e) && e.fault.code === "head_name_reused",
      )
    }))

  test(`${adapter}: §6.5 a queued input can never dangle; §6.3 dequeue drops only the prefix`, () =>
    withRig(async ({ records }) => {
      const root = user("queue")
      const a = user("queue-a")
      const b = user("queue-b")
      await records.commit({ blocks: [root], applyRefs: [], headChanges: [createHead("main", root.id)] })
      const ghost = user("ghost")
      await assert.rejects(
        records.commit({
          blocks: [],
          applyRefs: [],
          headChanges: [{ name: headNameFrom("main"), expect: { tip: root.id, epoch: 0 }, tip: root.id, epoch: 0, status: "open", dequeued: 0, enqueued: [ghost.id] }],
        }),
        (e: unknown) => isFault(e) && e.fault.code === "head_enqueue_dangling",
      )
      await records.commit({
        blocks: [a, b],
        applyRefs: [],
        headChanges: [{ name: headNameFrom("main"), expect: { tip: root.id, epoch: 0 }, tip: root.id, epoch: 0, status: "open", dequeued: 0, enqueued: [a.id, b.id] }],
      })
      const tip = user("advanced", [root.id])
      await records.commit({
        blocks: [tip],
        applyRefs: [],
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
        applyRefs: [],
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
        applyRefs: [],
        headChanges: [createHead("zulu", root.id)],
      })
      await records.commit({ blocks: [], applyRefs: [], headChanges: [createHead("alpha", root.id)] })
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
      await records.commit({ blocks: [good], applyRefs: [], headChanges: [] })
      const wrong = Block.create({
        type: BLOB_TYPE,
        payload: { blob, mediaType: "text/plain", size: bytes.byteLength + 1 },
        provenance,
        parents: [],
      })
      await assert.rejects(
        records.commit({ blocks: [wrong], applyRefs: [], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "blob_size_mismatch",
      )
      const dangling = Block.create({
        type: BLOB_TYPE,
        payload: { blob: "sha256:" + "0".repeat(64), mediaType: "text/plain", size: 1 },
        provenance,
        parents: [],
      })
      await assert.rejects(
        records.commit({ blocks: [dangling], applyRefs: [], headChanges: [] }),
        (e: unknown) => isFault(e) && e.fault.code === "blob_bytes_missing",
      )
    }))

  test(`${adapter}: §6.7 a closed head admits no change at the store floor — no advance, arrival or reopen`, () =>
    withRig(async ({ records }) => {
      const root = user("closed-floor")
      await records.commit({ blocks: [root], applyRefs: [], headChanges: [createHead("done", root.id)] })
      await records.commit({
        blocks: [],
        applyRefs: [],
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
        records.commit({ blocks: [arrival], applyRefs: [], headChanges: [reopen] }),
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
      const { root, call, result } = refChain("code/durable")
      await rig.records.commit({ blocks: [root, call, result], applyRefs: [result.id], headChanges: [createHead("main", root.id)] })
      const reopened = await rig.reopen()
      const at = await reopened.snapshot()
      assert.equal(at.block(result.id)?.id, result.id)
      assert.deepEqual(at.ref(refNameFrom("code/durable")), { name: "code/durable", block: root.id, result: result.id })
      assert.equal(at.head(headNameFrom("main"))?.tip, root.id)
    }))
}
