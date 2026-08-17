import { test } from "node:test"
import assert from "node:assert/strict"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { headNameFrom, storeKeyFrom } from "../../core/names.ts"
import { foldStoreView } from "../../core/store.ts"
import { decodeBlobRecord } from "../../core/blob.ts"
import { decodeMessage } from "../../core/message.ts"
import { encodeBundle, decodeBundle } from "../../core/bundle.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { FileBlobs } from "../../adapters/storage/file-blobs.ts"
import { FileRecords } from "../../adapters/storage/file-records.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class ScriptedModel implements Model {
  private readonly passes: ModelEvent[][]

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(_config: ModelConfig, _context: unknown, _signal: AbortSignal): AsyncIterable<ModelEvent> {
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

const text = (t: string): ModelEvent => ({ kind: "text", delta: t })
const call = (index: number, tool: string, input: JsonValue): ModelEvent => ({
  kind: "call",
  index,
  tool,
  inputDelta: JSON.stringify(input),
  tokens: 0,
})
const end: ModelEvent = { kind: "end", carry: null, usage: null }

const openStores = async (dir: string) => {
  const blobs = await FileBlobs.open(join(dir, "blobs"))
  const records = await FileRecords.open(join(dir, "records"), blobs)
  return { blobs, records }
}

const machineWith = (records: RecordStore, blobs: BlobStore, passes: ModelEvent[][]): Machine =>
  new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new ScriptedModel(passes),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    baseDelayMs: 10,
    sleep: async () => {},
  })

const headState = async (records: RecordStore) => {
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  return state
}

test("§5.6/§6.6 a copied record directory is a fork: IDs re-verify, the second machine continues, the first loses nothing", async () => {
  const dirA = await mkdtemp(join(tmpdir(), "berry-fork-a-"))
  const dirB = await mkdtemp(join(tmpdir(), "berry-fork-b-"))
  try {
    // -- machine A lives: blocks, a blob, a store entry, head advances --
    const a = await openStores(dirA)
    const carried = new TextEncoder().encode("carried across machines")
    const blobId = await a.blobs.put(carried) // §5.9: durable before the referencing commit
    const descriptor = Block.create({
      type: BLOB_TYPE,
      payload: { blob: blobId, mediaType: "text/plain", size: carried.byteLength },
      provenance,
      parents: [],
    })
    const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
    await a.records.commit({ blocks: [root, descriptor], headChanges: [Head.create(main, root.id)] })
    const machineA = machineWith(a.records, a.blobs, [
      [text("noted"), call(0, "sys_store", { key: "code/answer", value: descriptor.id }), end],
      [text("saved"), end],
    ])
    const input = msg({ role: "user", parts: [{ kind: "text", text: "keep this" }] })
    await a.records.commit({ blocks: [input], headChanges: [] })
    await machineA.send(main, input.id)
    await machineA.quiesce()
    const afterA = await headState(a.records)
    assert.ok(afterA.epoch >= 1)
    await a.records.close()

    // -- the carry is a byte copy; no Transfer entity exists (§5.6) --
    await cp(dirA, dirB, { recursive: true })

    // -- machine B opens the copy: replay re-verifies every block ID --
    const b = await openStores(dirB)
    const atB = await b.records.snapshot()
    const headB = await headState(b.records)
    assert.equal(headB.tip, afterA.tip)
    assert.equal(headB.epoch, afterA.epoch)

    // §8.2: the store is a fold of the chain itself — the copy carries it whole
    const entry = foldStoreView((id) => atB.block(id), headB.tip).get(storeKeyFrom("code/answer"))
    assert.ok(entry !== undefined)
    assert.equal(entry.block, descriptor.id)

    // §3.7: the descriptor claims, the bytes decide — after the carry
    const carriedDescriptor = atB.block(descriptor.id)
    assert.ok(carriedDescriptor !== undefined)
    const record = decodeBlobRecord(carriedDescriptor.payload)
    const bytes = await b.blobs.get(record.blob)
    assert.ok(bytes !== undefined)
    assert.equal(CODEC.blobId(bytes), blobId)
    assert.equal(new TextDecoder().decode(bytes), "carried across machines")

    // §19.3: composition is not portable graph state — no machine-local
    // path may appear in any canonical block payload
    const seen = new Set<string>()
    const stack: BlockId[] = [headB.tip, ...headB.inputQueue, descriptor.id]
    while (stack.length > 0) {
      const id = stack.pop()
      if (id === undefined || seen.has(id)) continue
      seen.add(id)
      const block = atB.block(id)
      assert.ok(block !== undefined)
      const canonical = CODEC.text(block.payload)
      assert.ok(!canonical.includes(dirA), `machine-local path leaked into ${block.type}`)
      assert.ok(!canonical.includes(dirB), `machine-local path leaked into ${block.type}`)
      stack.push(...block.parents)
    }
    assert.ok(seen.size >= 5) // the walk covered a real history, not a stub

    // -- §5.12: machine B boots and continues under its own authority --
    const machineB = machineWith(b.records, b.blobs, [[text("continued"), end]])
    await machineB.start()
    const go = msg({ role: "user", parts: [{ kind: "text", text: "go on" }] })
    await b.records.commit({ blocks: [go], headChanges: [] })
    await machineB.send(main, go.id)
    await machineB.quiesce()
    const afterB = await headState(b.records)
    assert.notEqual(afterB.tip, afterA.tip)
    assert.ok(afterB.epoch > afterA.epoch)
    let cursor: BlockId | undefined = afterB.tip
    const lineage: BlockId[] = []
    const atB2 = await b.records.snapshot()
    while (cursor !== undefined) {
      lineage.push(cursor)
      cursor = atB2.block(cursor)?.parents[0]
    }
    assert.ok(lineage.includes(afterA.tip)) // B's new work sits on the carried past
    await b.records.close()

    // -- the fork took nothing: A reopens exactly where it stopped --
    const a2 = await openStores(dirA)
    const headA2 = await headState(a2.records)
    assert.equal(headA2.tip, afterA.tip)
    assert.equal(headA2.epoch, afterA.epoch)
    await a2.records.close()
  } finally {
    await rm(dirA, { recursive: true, force: true })
    await rm(dirB, { recursive: true, force: true })
  }
})

test("§5.5/§5.6 a closure lands into a living history inert; the owner's own gesture makes it usable", async () => {
  // -- machine A's record holds a shareable tool beside private history --
  const aBlobs = new MemoryBlobs()
  const aRecords = new MemoryRecords(aBlobs)
  const program = new TextEncoder().encode("greeting program bytes")
  const programId = await aBlobs.put(program)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: programId, mediaType: "text/plain", size: program.byteLength },
    provenance,
    parents: [],
  })
  const tool = msg(
    { role: "user", parts: [{ kind: "text", text: "greet warmly" }, { kind: "block", block: descriptor.id }] },
    [descriptor.id],
  )
  const personal = msg({ role: "user", parts: [{ kind: "text", text: "private note" }] })
  await aRecords.commit({ blocks: [descriptor, tool, personal], headChanges: [] })

  // -- export: the closure of the chosen root as bytes, and only it --
  const atA = await aRecords.snapshot()
  const carried = await encodeBundle(
    (id) => atA.block(id),
    (id) => aBlobs.get(id),
    [tool.id],
  )
  const bundle = decodeBundle(carried) // B receives nothing but bytes
  assert.deepEqual(
    bundle.blocks.map((b) => b.id),
    [descriptor.id, tool.id], // parents first (§4.4); the private block is outside the closure
  )

  // -- machine B lives its own history: a head, a store entry, a shared dependency --
  const bBlobs = new MemoryBlobs()
  const bRecords = new MemoryRecords(bBlobs)
  const rootB = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await bRecords.commit({ blocks: [rootB], headChanges: [Head.create(main, rootB.id)] })
  await bBlobs.put(program)
  await bRecords.commit({ blocks: [descriptor], headChanges: [] }) // the dependency B already holds
  const machineB = machineWith(bRecords, bBlobs, [
    [text("mine"), call(0, "sys_store", { key: "mine/thing", value: rootB.id }), end],
    [text("named"), end],
    [call(0, "sys_store", { key: "notes/greeting", value: tool.id }), call(1, "sys_load", { key: tool.id }), end],
    [text("installed"), end],
  ])
  const mine = msg({ role: "user", parts: [{ kind: "text", text: "name my root" }] })
  await bRecords.commit({ blocks: [mine], headChanges: [] })
  await machineB.send(main, mine.id)
  await machineB.quiesce()
  const before = await headState(bRecords)
  const atB0 = await bRecords.snapshot()
  const mineEntry = foldStoreView((id) => atB0.block(id), before.tip).get(storeKeyFrom("mine/thing"))
  assert.ok(mineEntry !== undefined)

  // -- import is one blocks-only commit: bytes first (§5.9), overlap idempotent (§5.3) --
  for (const entry of bundle.blobs) await bBlobs.put(entry.bytes)
  await bRecords.commit({ blocks: [...bundle.blocks], headChanges: [] })

  // -- §5.5/§5.6: the import moved nothing local --
  const atB = await bRecords.snapshot()
  const after = await headState(bRecords)
  assert.equal(after.tip, before.tip)
  assert.equal(after.epoch, before.epoch)
  assert.deepEqual(after.inputQueue, [])
  let heads = 0
  for (const _ of atB.headsInNameOrder()) heads += 1
  assert.equal(heads, 1) // imported blocks alone created no Head
  const foldedAfter = foldStoreView((id) => atB.block(id), after.tip)
  assert.deepEqual(foldedAfter.get(storeKeyFrom("mine/thing")), mineEntry) // the local store untouched
  assert.equal(foldedAfter.get(storeKeyFrom("notes/greeting")), undefined) // the import brought no names (§5.6)

  // -- the owner's own gesture: name it, read it --
  const install = msg({ role: "user", parts: [{ kind: "text", text: "install the shared tool" }] })
  await bRecords.commit({ blocks: [install], headChanges: [] })
  await machineB.send(main, install.id)
  await machineB.quiesce()
  const atB2 = await bRecords.snapshot()
  const named = foldStoreView((id) => atB2.block(id), (await headState(bRecords)).tip).get(storeKeyFrom("notes/greeting"))
  assert.ok(named !== undefined)
  assert.equal(named.block, tool.id)
  let usedImported = false
  let cursor: BlockId | undefined = (await headState(bRecords)).tip
  while (cursor !== undefined) {
    const block = atB2.block(cursor)
    assert.ok(block !== undefined)
    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "tool_result" && message.status === "ok") {
        const callBlock = atB2.block(message.call)
        assert.ok(callBlock !== undefined)
        const callMessage = decodeMessage(callBlock.payload)
        if (callMessage.role === "tool_call" && callMessage.tool === "sys_load") usedImported = true
      }
    }
    cursor = block.parents[0]
  }
  assert.ok(usedImported) // the imported block entered B's own trajectory through B's own call
  const bytes = await bBlobs.get(programId)
  assert.ok(bytes !== undefined)
  assert.equal(CODEC.blobId(bytes), programId) // §3.7 after the carry: the bytes decide
})
