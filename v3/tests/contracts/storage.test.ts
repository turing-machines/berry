import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { isFault } from "../../core/fault.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, refNameFrom } from "../../core/names.ts"
import { createHeadState } from "../../core/head.ts"
import { encodeProcessId } from "../../core/process.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { FileRecords } from "../../adapters/storage/file-records.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { FileBlobs } from "../../adapters/storage/file-blobs.ts"
import { TestStore, userText, assistantText } from "../helpers/blocks.ts"

type RecordsHarness = Readonly<{
  store: RecordStore
  reopen?: () => Promise<RecordStore>
}>

const recordFactories: readonly Readonly<{ name: string; make: () => Promise<RecordsHarness> }>[] = [
  { name: "MemoryRecords", make: async () => ({ store: new MemoryRecords() }) },
  {
    name: "FileRecords",
    make: async () => {
      const dir = await mkdtemp(join(tmpdir(), "berry-records-"))
      const store = await FileRecords.open(dir)
      return {
        store,
        reopen: async () => {
          await store.close()
          return FileRecords.open(dir)
        },
      }
    },
  },
]

const blobFactories: readonly Readonly<{ name: string; make: () => Promise<BlobStore> }>[] = [
  { name: "MemoryBlobs", make: async () => new MemoryBlobs() },
  { name: "FileBlobs", make: async () => FileBlobs.open(await mkdtemp(join(tmpdir(), "berry-blobs-"))) },
]

const refPair = (kit: TestStore, tip: BlockId, name: string, target: BlockId) => {
  const call = kit.message(
    { role: "tool_call", tool: "sys_ref", input: { name, at: { block: target } }, targets: { at: target } },
    tip,
  )
  const result = kit.message({ role: "tool_result", call: call.id, status: "ok", ref: { name, block: target } }, call.id)
  return { call, result }
}

for (const factory of recordFactories) {
  test(`${factory.name}: blocks, ref application and head create commit atomically with snapshot isolation`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const target = kit.message(assistantText("the named block"), root.id)
    const { call, result } = refPair(kit, target.id, "code/search", target.id)

    const before = await store.snapshot()
    await store.commit({
      blocks: [root, target, call, result],
      applyRefs: [result.id],
      headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), result.id) }],
    })
    const after = await store.snapshot()

    assert.equal(await store.getBlock(before, root.id), undefined)
    assert.equal((await store.getBlock(after, root.id))?.id, root.id)
    assert.equal(await store.getRef(before, refNameFrom("code/search")), undefined)
    assert.equal((await store.getRef(after, refNameFrom("code/search")))?.block, target.id)
    assert.equal((await store.getHead(after, headNameFrom("main")))?.tip, result.id)
  })

  test(`${factory.name}: a conflicting commit fails without partially applying anything`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const next = kit.message(assistantText("next"), root.id)
    await store.commit({
      blocks: [root],
      applyRefs: [],
      headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), root.id) }],
    })
    await assert.rejects(
      store.commit({
        blocks: [next],
        applyRefs: [],
        headChanges: [
          { kind: "advance", name: headNameFrom("main"), expectedTip: next.id, expectedEpoch: 0, nextTip: next.id, dequeueCount: 0 },
        ],
      }),
      (e: unknown) => isFault(e) && e.fault.code === "head_conflict",
    )
    const at = await store.snapshot()
    assert.equal(await store.getBlock(at, next.id), undefined, "failed commit must not append blocks")
    assert.equal((await store.getHead(at, headNameFrom("main")))?.tip, root.id)
  })

  test(`${factory.name}: re-admitting an identical BlockId is idempotent; importing blocks never mutates Refs`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const target = kit.message(assistantText("content"), root.id)
    const { call, result } = refPair(kit, target.id, "code/search", target.id)

    await store.commit({ blocks: [root, target, call, result], applyRefs: [], headChanges: [] })
    await store.commit({ blocks: [root, target], applyRefs: [], headChanges: [] })
    const at = await store.snapshot()
    assert.equal(await store.getRef(at, refNameFrom("code/search")), undefined, "import alone never mutates local Refs")

    await store.commit({ blocks: [], applyRefs: [result.id], headChanges: [] })
    const applied = await store.snapshot()
    assert.equal((await store.getRef(applied, refNameFrom("code/search")))?.block, target.id)

    await assert.rejects(
      store.commit({ blocks: [], applyRefs: [result.id], headChanges: [] }),
      (e: unknown) => isFault(e) && e.fault.code === "apply_ref_repeated",
    )
  })

  test(`${factory.name}: clearing a Ref removes RefState but never a block`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const target = kit.message(assistantText("content"), root.id)
    const { call, result } = refPair(kit, target.id, "code/search", target.id)
    const clearCall = kit.message(
      { role: "tool_call", tool: "sys_ref", input: { name: "code/search", at: null }, targets: {} },
      result.id,
    )
    const clearResult = kit.message(
      { role: "tool_result", call: clearCall.id, status: "ok", ref: { name: "code/search", block: null } },
      clearCall.id,
    )
    // Storage law 2: one applied result per decoded name per commit.
    await assert.rejects(
      store.commit({
        blocks: [root, target, call, result, clearCall, clearResult],
        applyRefs: [result.id, clearResult.id],
        headChanges: [],
      }),
      (e: unknown) => isFault(e) && e.fault.code === "apply_ref_conflict",
    )
    await store.commit({ blocks: [root, target, call, result], applyRefs: [result.id], headChanges: [] })
    await store.commit({ blocks: [clearCall, clearResult], applyRefs: [clearResult.id], headChanges: [] })
    const at = await store.snapshot()
    assert.equal(await store.getRef(at, refNameFrom("code/search")), undefined)
    assert.equal((await store.getBlock(at, target.id))?.id, target.id)
  })

  test(`${factory.name}: Head names are durable identities even after close`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    await store.commit({
      blocks: [root],
      applyRefs: [],
      headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), root.id) }],
    })
    await store.commit({ blocks: [], applyRefs: [], headChanges: [{ kind: "close", name: headNameFrom("main"), expectedEpoch: 0 }] })
    await assert.rejects(
      store.commit({
        blocks: [],
        applyRefs: [],
        headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), root.id) }],
      }),
      (e: unknown) => isFault(e) && e.fault.code === "head_name_used",
    )
  })

  test(`${factory.name}: enqueue rejects dangling blocks; advance dequeues exactly the captured prefix`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const input1 = kit.message(userText("one"))
    const input2 = kit.message(userText("two"))
    const landed = kit.message(userText("landed"), root.id)
    await store.commit({
      blocks: [root],
      applyRefs: [],
      headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), root.id) }],
    })
    await assert.rejects(
      store.commit({ blocks: [], applyRefs: [], headChanges: [{ kind: "enqueue", name: headNameFrom("main"), blocks: [input1.id] }] }),
      (e: unknown) => isFault(e) && e.fault.code === "head_enqueue_dangling",
    )
    await store.commit({
      blocks: [input1, input2],
      applyRefs: [],
      headChanges: [{ kind: "enqueue", name: headNameFrom("main"), blocks: [input1.id, input2.id] }],
    })
    await store.commit({
      blocks: [landed],
      applyRefs: [],
      headChanges: [
        { kind: "advance", name: headNameFrom("main"), expectedTip: root.id, expectedEpoch: 0, nextTip: landed.id, dequeueCount: 1 },
      ],
    })
    const at = await store.snapshot()
    const head = await store.getHead(at, headNameFrom("main"))
    assert.deepEqual(head?.inputQueue, [input2.id])
    assert.equal(head?.tip, landed.id)
  })

  test(`${factory.name}: interrupt fences the epoch and may enqueue its cause atomically`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const cause = kit.message(userText("stop and look"))
    await store.commit({
      blocks: [root],
      applyRefs: [],
      headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), root.id) }],
    })
    await store.commit({
      blocks: [cause],
      applyRefs: [],
      headChanges: [{ kind: "interrupt", name: headNameFrom("main"), cause: cause.id }],
    })
    const at = await store.snapshot()
    const head = await store.getHead(at, headNameFrom("main"))
    assert.equal(head?.epoch, 1)
    assert.deepEqual(head?.inputQueue, [cause.id])
  })

  test(`${factory.name}: a second result for the same call on one path is rejected`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const call = kit.message({ role: "tool_call", tool: "some_tool", input: {}, targets: {} }, root.id)
    const first = kit.message(
      { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_failed" } },
      call.id,
    )
    const second = kit.message(
      { role: "tool_result", call: call.id, status: "cancelled", fault: { code: "cancelled" } },
      first.id,
    )
    await assert.rejects(
      store.commit({ blocks: [root, call, first, second], applyRefs: [], headChanges: [] }),
      (e: unknown) => isFault(e) && e.fault.code === "result_duplicate_on_path",
    )
  })

  test(`${factory.name}: a process block requires its launching call as first parent`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    const call = kit.message({ role: "tool_call", tool: "sys_exec", input: {}, targets: { at: root.id } }, root.id)
    const pid = encodeProcessId(headNameFrom("main"), call.id)
    const good = kit.message(
      { role: "tool_call", tool: "noop", input: {}, targets: {} },
      call.id,
    )
    const orphanProcess = kit.add(
      (await import("../../core/block.ts")).createBlock({
        type: (await import("../../core/block.ts")).PROCESS_TYPE,
        payload: { process: pid, event: "stdout", part: { kind: "text", text: "hi" } } as JsonValue,
        provenance: { kind: "machine", data: null },
        parents: [good.id],
      }),
    )
    await assert.rejects(
      store.commit({ blocks: [root, call, good, orphanProcess], applyRefs: [], headChanges: [] }),
      (e: unknown) => isFault(e) && e.fault.code === "process_parent_invalid",
    )
  })

  test(`${factory.name}: listHeads yields canonical HeadName byte order`, async () => {
    const { store } = await factory.make()
    const kit = new TestStore()
    const root = kit.message(userText("root"))
    await store.commit({
      blocks: [root],
      applyRefs: [],
      headChanges: [{ kind: "create", state: createHeadState(headNameFrom("zeta"), root.id) }],
    })
    await store.commit({ blocks: [], applyRefs: [], headChanges: [{ kind: "create", state: createHeadState(headNameFrom("alpha"), root.id) }] })
    const names: string[] = []
    for await (const head of store.listHeads(await store.snapshot())) names.push(head.name)
    assert.deepEqual(names, ["alpha", "zeta"])
  })

  if (factory.name === "FileRecords") {
    test(`${factory.name}: reopening a store rebuilds blocks, refs and heads from the log`, async () => {
      const harness = await factory.make()
      const kit = new TestStore()
      const root = kit.message(userText("root"))
      const target = kit.message(assistantText("content"), root.id)
      const { call, result } = refPair(kit, target.id, "code/search", target.id)
      await harness.store.commit({
        blocks: [root, target, call, result],
        applyRefs: [result.id],
        headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), result.id) }],
      })
      const reopened = await harness.reopen!()
      const at = await reopened.snapshot()
      assert.equal((await reopened.getBlock(at, target.id))?.id, target.id)
      assert.equal((await reopened.getRef(at, refNameFrom("code/search")))?.block, target.id)
      assert.equal((await reopened.getHead(at, headNameFrom("main")))?.tip, result.id)
      await assert.rejects(
        reopened.commit({
          blocks: [],
          applyRefs: [],
          headChanges: [{ kind: "create", state: createHeadState(headNameFrom("main"), root.id) }],
        }),
        (e: unknown) => isFault(e) && e.fault.code === "head_name_used",
      )
    })
  }
}

for (const factory of blobFactories) {
  test(`${factory.name}: bytes round-trip by digest, idempotently, without aliasing`, async () => {
    const store = await factory.make()
    const bytes = new TextEncoder().encode("immutable bytes")
    const id = await store.put(bytes)
    bytes[0] = 0
    const again = await store.put(new TextEncoder().encode("immutable bytes"))
    assert.equal(id, again)
    const readBack = await store.get(again)
    assert.equal(new TextDecoder().decode(readBack!), "immutable bytes")
    readBack![0] = 0
    const fresh = await store.get(again)
    assert.equal(new TextDecoder().decode(fresh!), "immutable bytes")
    assert.equal(await store.get(id.replace(/.$/, "0") as never), undefined)
  })
}
