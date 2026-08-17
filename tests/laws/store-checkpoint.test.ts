import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isFault } from "../../core/fault.ts"
import type { Block as BlockType } from "../../core/block.ts"
import { Block, GRAPH_PARENT_UNKNOWN, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, storeKeyFrom } from "../../core/names.ts"
import type { BlockReader } from "../../core/store.ts"
import { CHECKPOINT_OP, foldStoreEntry, foldStoreView, refoldStoreView, STORE_CHECKPOINT_KEY } from "../../core/store.ts"
import { foldWindow } from "../../core/window.ts"
import { isJsonObject } from "../../core/json.ts"
import { machineStorePair, runSetup, storeCheckpointBlocks } from "../../machine/systools.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { bakeBundle } from "../../composition/bake.ts"
import { boot } from "../../composition/boot.ts"

/** A fresh hand-built line per test — `seed` differentiates content so
 * ids never collide across tests and the in-process fold memo cannot
 * leak one test's walk into another's. */
const rig = (seed: string) => {
  const blocks = new Map<string, BlockType>()
  const keep = (...batch: readonly BlockType[]): void => {
    for (const one of batch) blocks.set(one.id as string, one)
  }
  const read: BlockReader = (id) => blocks.get(id as string)
  const content = (text: string): BlockType => {
    const block = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: `${seed}: ${text}` }] },
      provenance: { kind: "adapter", data: { via: "test" } },
      parents: [],
    })
    keep(block)
    return block
  }
  const root = content("root")
  let tip: BlockId = root.id
  const put = (key: string, block: BlockType | null): readonly BlockType[] => {
    const pair =
      block === null
        ? machineStorePair(tip, "test.store", { key, value: null }, {}, { key, block: null })
        : machineStorePair(tip, "test.store", { key, value: block.id }, { block: block.id }, { key, block: block.id })
    keep(pair.call, pair.result)
    tip = pair.tip
    return [pair.call, pair.result]
  }
  return { blocks, keep, read, content, put, root, tip: () => tip, advance: (to: BlockId) => (tip = to) }
}

test("§8.4 the fold terminates at the checkpoint: a reader blind to everything beneath answers whole, while the verifying refold demands the chain", () => {
  const line = rig("terminal")
  const beneath: BlockType[] = [line.root]
  const a = line.content("alpha")
  const b = line.content("beta")
  beneath.push(a, b, ...line.put("notes/a", a), ...line.put("notes/b", b))
  const laid = storeCheckpointBlocks(line.read, line.tip())
  line.keep(...laid.blocks)
  line.advance(laid.tip)
  const c = line.content("gamma")
  line.put("notes/c", c)
  line.put("notes/a", null) // a clear ABOVE the checkpoint shadows the map beneath
  // the truncated reader: everything the checkpoint summarizes is gone
  const missing = new Set(beneath.map((one) => one.id as string))
  const truncated: BlockReader = (id) => (missing.has(id as string) ? undefined : line.read(id))
  const view = foldStoreView(truncated, line.tip())
  assert.equal(view.get(storeKeyFrom("notes/b"))?.block, b.id, "the checkpoint's map answers for the missing past")
  assert.equal(view.get(storeKeyFrom("notes/c"))?.block, c.id)
  assert.equal(view.get(storeKeyFrom("notes/a")), undefined, "a later clear shadows the checkpointed entry")
  assert.equal(view.get(STORE_CHECKPOINT_KEY), undefined, "the cache never enters the view")
  assert.throws(
    () => refoldStoreView(truncated, line.tip()),
    (e: unknown) => isFault(e) && e.fault.code === GRAPH_PARENT_UNKNOWN,
    "the verifier honors no cache — it walks the whole chain or faults",
  )
  // the law's witness: over the full chain, fold and refold agree exactly
  assert.deepEqual(new Map(foldStoreView(line.read, line.tip())), new Map(refoldStoreView(line.read, line.tip())))
  // the single-key fold answers from the same map through the same terminal
  assert.equal(foldStoreEntry(truncated, line.tip(), storeKeyFrom("notes/b"))?.block, b.id)
  assert.equal(foldStoreEntry(truncated, line.tip(), STORE_CHECKPOINT_KEY), undefined)
})

test("§8.4 the checkpoint is deterministic: one view, one content id — two mints at one tip are byte-identical", () => {
  const line = rig("deterministic")
  line.put("notes/x", line.content("x"))
  const first = storeCheckpointBlocks(line.read, line.tip())
  const second = storeCheckpointBlocks(line.read, line.tip())
  assert.equal(first.blocks[0]?.id, second.blocks[0]?.id, "the content block's id is a pure function of the view")
})

test("§8.4 charity is total: an unreadable checkpoint is inert — the walk passes it and the machine is slower, never different", () => {
  const line = rig("charity")
  const a = line.content("kept")
  line.put("notes/kept", a)
  // a forged checkpoint whose content no reader can decode
  const garbage = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "not a map" }, { kind: "text", text: "two parts never decode inline" }] },
    provenance: { kind: "adapter", data: { via: "test" } },
    parents: [],
  })
  line.keep(garbage)
  const pair = machineStorePair(
    line.tip(),
    CHECKPOINT_OP,
    { key: STORE_CHECKPOINT_KEY as string, value: garbage.id as string },
    { block: garbage.id },
    { key: STORE_CHECKPOINT_KEY as string, block: garbage.id },
  )
  line.keep(pair.call, pair.result)
  line.advance(pair.tip)
  const view = foldStoreView(line.read, line.tip())
  assert.equal(view.get(storeKeyFrom("notes/kept"))?.block, a.id, "the walk continued past the unreadable cache")
  assert.deepEqual(new Map(view), new Map(refoldStoreView(line.read, line.tip())))
})

test("§8.4/§9.4 a checkpoint pair never projects: the window shows the conversation, never the fold's cache", () => {
  const line = rig("window")
  const a = line.content("visible")
  const visiblePair = line.put("notes/visible", a)
  const laid = storeCheckpointBlocks(line.read, line.tip())
  line.keep(...laid.blocks)
  line.advance(laid.tip)
  const shown = foldWindow(line.read, line.tip(), undefined, undefined).blocks
  const ops = shown.map((one) => (isJsonObject(one.provenance.data) ? one.provenance.data["op"] : undefined))
  assert.ok(!ops.includes(CHECKPOINT_OP), "no checkpoint block holds a window seat")
  assert.ok(shown.some((one) => one.id === visiblePair[0]?.id), "ordinary store pairs still project")
})

test("§8.4/§13.3 a run-born head is born checkpointed: its cold fold never walks the caller's past", () => {
  const line = rig("birth")
  const inherited = line.content("the caller's standing note")
  line.put("notes/task", inherited)
  const callBlock = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "birth: the run call anchor" }] },
    provenance: { kind: "adapter", data: { via: "test" } },
    parents: [line.tip()],
  })
  line.keep(callBlock)
  const pin = line.content("the child's standing prompt")
  const setup = runSetup(line.read, callBlock.id, [pin.id], headNameFrom("child"), headNameFrom("main"), [], true)
  line.keep(...setup.blocks)
  // a reader holding ONLY the setup answers the child's whole store
  const local = new Map(setup.blocks.map((one) => [one.id as string, one]))
  const bare: BlockReader = (id) => local.get(id as string)
  const view = foldStoreView(bare, setup.tip)
  assert.ok(view.get(storeKeyFrom("context")) !== undefined, "the birth statement stands")
  assert.ok(view.get(storeKeyFrom("head")) !== undefined, "the head note stands")
  assert.equal(view.get(storeKeyFrom("notes/task"))?.block, inherited.id, "the inherited entry answers from the birth checkpoint")
  assert.equal(view.get(STORE_CHECKPOINT_KEY), undefined)
  // and over the full graph, fold and refold agree exactly
  assert.deepEqual(new Map(foldStoreView(line.read, setup.tip)), new Map(refoldStoreView(line.read, setup.tip)))
})

test("§8.4/§19.1 the seed is born checkpointed: the booted root's fold equals its refold and carries no cache key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-checkpoint-"))
  try {
    await mkdir(join(dir, "prompts"), { recursive: true })
    await mkdir(join(dir, "run", "main"), { recursive: true })
    await writeFile(join(dir, "prompts", "identity.md"), "I am the checkpointed machine.")
    await writeFile(join(dir, "run", "main", "spec.json"), JSON.stringify({ context: ["prompts/identity"] }))
    const blobs = new MemoryBlobs()
    const records = new MemoryRecords(blobs)
    await boot(records, blobs, (await bakeBundle(dir)).bytes)
    const at = await records.snapshot()
    const state = at.head(headNameFrom("main"))
    assert.ok(state !== undefined)
    const read: BlockReader = (id) => at.block(id)
    const fold = foldStoreView(read, state.tip)
    assert.deepEqual(new Map(fold), new Map(refoldStoreView(read, state.tip)))
    assert.equal(fold.get(STORE_CHECKPOINT_KEY), undefined, "the cache never enters the view")
    assert.ok(fold.get(storeKeyFrom("window/after")) !== undefined, "the boundary still closes genesis past the checkpoint")
    // the checkpoint pair sits BENEATH the boundary — born invisible
    const boundary = fold.get(storeKeyFrom("window/after"))
    assert.ok(boundary !== undefined)
    const window = foldWindow(read, state.tip, { block: boundary.block, establishedBy: boundary.result }, undefined).blocks
    assert.deepEqual(window, [], "genesis plumbing, checkpoint included, never enters the window")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
