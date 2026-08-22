import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import type { Hash } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import { draftOf, idOf } from "../tape/block.ts"
import { MemoryBlobStore, MemoryTape } from "../adapters/memory-storage.ts"
import { ScriptedModel, say, trap } from "../adapters/scripted-model.ts"
import { Processor } from "../processor/processor.ts"
import { writeRegister } from "../processor/registers.ts"
import { reach } from "../tape/closure.ts"
import { Port } from "../world/port.ts"
import { lazyBlobStore } from "../world/disk.ts"
import { readTree, treeDrafts } from "../world/tree.ts"
import { WatchableTape } from "../tape/watch.ts"
import { serve } from "../server/server.ts"
import { decodeBundle, encodeBundle } from "../tape/bundle.ts"

/**
 * The closure road (§8): the unit of exchange in, the reach back out —
 * trees over the existing atoms, quiet commit, idempotent by address.
 */

const grove = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "berry-tree-"))
  writeFileSync(join(dir, "ROUTINE.md"), "# researcher\nread widely.", "utf8")
  mkdirSync(join(dir, "steps"))
  writeFileSync(join(dir, "steps", "one.md"), "step one", "utf8")
  writeFileSync(join(dir, "steps", "two.md"), "step two", "utf8")
  mkdirSync(join(dir, "steps", "deep"))
  writeFileSync(join(dir, "steps", "deep", "three.md"), "step three", "utf8")
  return dir
}

const resultsOf = (processor: Processor, tape: MemoryTape): string[] => {
  const out: string[] = []
  for (const hash of tape.scan()) {
    const block = processor.read(hash)
    if (block?.body.kind === "result") out.push(JSON.stringify(block.body.content))
  }
  return out
}

test("a tree commits as a closure and reads back whole — quiet, idempotent, carried by the referential closure law alone", () => {
  const dir = grove()
  try {
    const tape = new MemoryTape()
    const processor = new Processor(tape, new ScriptedModel([]))
    const port = new Port(processor)
    const { root, drafts } = treeDrafts(dir)
    port.commit(drafts)
    // read back whole
    assert.deepEqual(readTree(processor.read, root), {
      "ROUTINE.md": "# researcher\nread widely.",
      "steps/one.md": "step one",
      "steps/two.md": "step two",
      "steps/deep/three.md": "step three",
    })
    // the reach carries every record of the tree
    const held = reach(processor.read, root)
    assert.ok(held.size >= drafts.length)
    // quiet: stored data queues nowhere, nothing has a runnable cycle
    assert.equal(processor.state().chain.inputQueue.length, 0)
    assert.equal(processor.runnable(processor.state().chain), false)
    // idempotent: re-commit the same grove adds nothing and keeps the root
    const before = [...tape.scan()].length
    const again = treeDrafts(dir)
    port.commit(again.drafts)
    assert.equal(again.root, root)
    assert.equal([...tape.scan()].length, before)
    // a changed leaf costs exactly its path: leaf + parent trees to the root
    writeFileSync(join(dir, "steps", "deep", "three.md"), "step three, revised", "utf8")
    const revised = treeDrafts(dir)
    port.commit(revised.drafts)
    assert.notEqual(revised.root, root)
    assert.equal([...tape.scan()].length, before + 4) // leaf, deep, steps, root
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the closure endpoints — a bundle commits whole or not at all; the reach comes back in tape order", async () => {
  const dir = grove()
  const tape = new WatchableTape(new MemoryTape())
  const processor = new Processor(tape, new ScriptedModel([]))
  const port = new Port(processor)
  const server = serve({ processor, port, tape, bytes: new MemoryBlobStore(), model: "scripted", machineId: "line-of-this-fixture" })
  const base = await new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  })
  try {
    const { root, drafts } = treeDrafts(dir)
    const committed = await fetch(`${base}/closure`, { method: "POST", body: await encodeBundle(drafts) })
    assert.equal(committed.status, 201)
    const { committed: ids } = (await committed.json()) as { committed: string[] }
    assert.equal(ids.length, drafts.length)
    assert.equal(ids[ids.length - 1], root as string) // roots commit last

    const page = await decodeBundle(new Uint8Array(await (await fetch(`${base}/closure?root=${encodeURIComponent(root as string)}`)).arrayBuffer()))
    assert.equal(page.records.length, drafts.length)
    const byId = new Map(page.records.map((draft) => [idOf(draft) as string, { id: idOf(draft), ...draft }]))
    assert.deepEqual(readTree((hash) => byId.get(hash as string) as never, root as Hash), readTree(processor.read, root))
    assert.equal(idOf(page.records[page.records.length - 1] as Draft), root) // the closure read back ends at its root

    // atomicity: one junk line refuses the whole bundle — nothing commits;
    // the form is the records' own canonical bytes, so junk is undecodable
    const before = [...tape.scan()].length
    const fine = await encodeBundle([draftOf({ kind: "data", content: [{ kind: "text", text: "fine" }] }, "world")])
    const junk = new TextEncoder().encode('{"parents":["not-an-address"],"body":{"kind":"junk"},"provenance":"world"}\n\n')
    const torn = new Uint8Array(fine.length - 1 + junk.length) // the fine record, then the junk line in its place
    torn.set(fine.subarray(0, fine.length - 1), 0)
    torn.set(junk, fine.length - 1)
    const refused = await fetch(`${base}/closure`, { method: "POST", body: torn })
    assert.equal(refused.status, 400)
    assert.match(String(((await refused.json()) as { fault: { hint?: string } }).fault.hint), /nothing committed/)
    assert.equal([...tape.scan()].length, before)
    // a non-canonical line — the same record, a stray space — is not a record line
    const spaced = new TextEncoder().encode('{"parents": [],"body":{"kind":"data","content":[]},"provenance":"world"}\n\n')
    const loose = await fetch(`${base}/closure`, { method: "POST", body: spaced })
    assert.equal(((await loose.json()) as { fault: { code: string } }).fault.code, "bundle_undecodable")

    const lost = await fetch(`${base}/closure?root=sha256:${"9".repeat(64)}`)
    assert.equal(lost.status, 404)
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the closure endpoint is not a forge — trace records, foreign provenance and dangling parents are refused whole", async () => {
  const tape = new WatchableTape(new MemoryTape())
  const processor = new Processor(tape, new ScriptedModel([]))
  const port = new Port(processor)
  const server = serve({ processor, port, tape, bytes: new MemoryBlobStore(), model: "scripted", machineId: "line-of-this-fixture" })
  const base = await new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  })
  try {
    const before = [...tape.scan()].length
    const post = async (records: readonly Draft[]) => fetch(`${base}/closure`, { method: "POST", body: await encodeBundle(records) })
    // a forged trace record: an input smuggled through the data endpoint
    const forged = await post([draftOf({ kind: "input", content: [{ kind: "text", text: "smuggled" }] }, "world")])
    assert.equal(forged.status, 400)
    assert.equal(((await forged.json()) as { fault: { code: string } }).fault.code, "closure_forbidden")
    // a spoofed author: stored data claiming the model spoke
    const spoofed = await post([draftOf({ kind: "data", content: [{ kind: "text", text: "x" }] }, "model")])
    assert.equal(((await spoofed.json()) as { fault: { code: string } }).fault.code, "closure_forbidden")
    // a broken bundle: a parent that neither stands nor commits earlier
    const broken = await post([draftOf({ kind: "data", content: [] }, "world", ("sha256:" + "7".repeat(64)) as Hash)])
    assert.equal(((await broken.json()) as { fault: { code: string } }).fault.code, "closure_broken")
    assert.equal([...tape.scan()].length, before) // nothing committed through any refusal
  } finally {
    server.close()
  }
})

test("an edge points only at what is written — the MEDIUM refuses a record whose parent neither stands nor commits earlier in the same commit, so tape order is parents-first by construction", () => {
  const processor = new Processor(new MemoryTape(), new ScriptedModel([]))
  const port = new Port(processor)
  const ghost = ("sha256:" + "a".repeat(64)) as Hash
  assert.throws(() => processor.commit([draftOf({ kind: "data", content: [{ kind: "block", block: ghost }] }, "world")]), /an edge points only at what is written/)
  // the same edge commits when its parent commits earlier in the commit
  const leaf = draftOf({ kind: "data", content: [{ kind: "text", text: "leaf" }] }, "world")
  const root = draftOf({ kind: "data", content: [{ kind: "block", block: idOf(leaf) }] }, "world")
  assert.equal(processor.commit([leaf, root]).length, 2)
  assert.throws(() => processor.commit([root, draftOf({ kind: "data", content: [{ kind: "block", block: ("sha256:" + "b".repeat(64)) as Hash }] }, "world")]), /an edge points only/)
  // a descriptor's blob edge points into the blob store, never at a record: it commits unchecked
  assert.equal(port.commit([draftOf({ kind: "bytes", blob: ("sha256:" + "c".repeat(64)) as Hash, mediaType: "image/png", size: 1 }, "world")]).length, 1)
})

test("the bundle form refuses a repeated record and a child before its parent — the form IS commit order, each record once", async () => {
  const tape = new WatchableTape(new MemoryTape())
  const processor = new Processor(tape, new ScriptedModel([]))
  const port = new Port(processor)
  const server = serve({ processor, port, tape, bytes: new MemoryBlobStore(), model: "scripted", machineId: "line-of-this-fixture" })
  const base = await new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  })
  try {
    const leaf = draftOf({ kind: "data", content: [{ kind: "text", text: "leaf" }] }, "world")
    const root = draftOf({ kind: "data", content: [{ kind: "block", block: idOf(leaf) }] }, "world")
    const codeOf = async (records: readonly Draft[]) =>
      ((await (await fetch(`${base}/closure`, { method: "POST", body: await encodeBundle(records) })).json()) as { fault?: { code: string }; committed?: string[] })
    assert.equal((await codeOf([leaf, leaf, root])).fault?.code, "bundle_undecodable") // a record twice
    assert.equal((await codeOf([root, leaf])).fault?.code, "bundle_undecodable") // the child before its parent
    assert.equal((await codeOf([leaf, root])).committed?.length, 2) // the form, kept
    // a parent that does NOT travel is the receiver's to have: the changed path alone commits
    const leaf2 = draftOf({ kind: "data", content: [{ kind: "text", text: "leaf two" }] }, "world")
    const root2 = draftOf({ kind: "data", content: [{ kind: "block", block: idOf(leaf) }, { kind: "block", block: idOf(leaf2) }] }, "world")
    assert.equal((await codeOf([leaf2, root2])).committed?.length, 2)
  } finally {
    server.close()
  }
})

test("the tree reader refuses a malformed manifest — names are plain and every target rides as a typed edge", () => {
  const tape = new MemoryTape()
  const processor = new Processor(tape, new ScriptedModel([]))
  const port = new Port(processor)
  const [leaf] = port.commit([{ parents: [], body: { kind: "data", content: [{ kind: "text", text: "x" }] }, provenance: "world" } satisfies Draft])
  assert.ok(leaf !== undefined)
  const [evil] = port.commit([
    {
      parents: [leaf.id],
      body: {
        kind: "data",
        content: [
          { kind: "json", value: { tree: { "../escape": leaf.id as string } } },
          { kind: "block", block: leaf.id },
        ],
      },
      provenance: "world",
    } satisfies Draft,
  ])
  assert.ok(evil !== undefined)
  assert.throws(() => readTree(processor.read, evil.id), /not a tree record/)
  const [untyped] = port.commit([
    draftOf({ kind: "data", content: [{ kind: "json", value: { tree: { "leaf.md": leaf.id as string } } }] }, "world"),
  ])
  assert.ok(untyped !== undefined)
  assert.throws(() => readTree(processor.read, untyped.id), /not a tree record/)
})

test("a leaf is text or it is refused — binary never commits garbled", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-bin-"))
  try {
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0xff, 0x00, 0xc3, 0x28]))
    writeFileSync(join(dir, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))
    // without a blob store the refusal states where the payload belongs
    assert.throws(() => treeDrafts(dir), /not a small UTF-8 text — payloads ride the blob store/)
    // with a blob store the leaf is a descriptor — the type is the NAME's
    // declaration (extension), never a content sniff; an unknown
    // extension stays opaque bytes. THE LAZY WORKSPACE: the payload does
    // NOT enter the blob store at the walk — the disk already holds it —
    // and the restorer pulls it in, hash-verified, on first read by
    // address
    const blobs = new MemoryBlobStore()
    const restoring = lazyBlobStore(blobs)
    const { drafts, index } = treeDrafts(dir, restoring)
    const descriptors = drafts.filter((held) => held.body.kind === "bytes")
    const types = descriptors.map((held) => (held.body.kind === "bytes" ? held.body.mediaType : "")).sort()
    assert.deepEqual(types, ["application/octet-stream", "image/png"])
    const bin = descriptors.find((held) => held.body.kind === "bytes" && held.body.mediaType === "application/octet-stream")
    assert.ok(bin !== undefined && bin.body.kind === "bytes")
    assert.equal(blobs.has(bin.body.blob), false) // nothing copied at the walk
    restoring.index(index)
    assert.deepEqual([...restoring.read(bin.body.blob)], [0xff, 0x00, 0xc3, 0x28]) // the read restores
    assert.equal(blobs.has(bin.body.blob), true) // and the payload now stands
    // a file that dies before its first read answers as a tombstone
    const png = descriptors.find((held) => held.body.kind === "bytes" && held.body.mediaType === "image/png")
    assert.ok(png !== undefined && png.body.kind === "bytes")
    rmSync(join(dir, "shot.png"))
    assert.equal(restoring.has(png.body.blob), false)
    // a changed file cannot answer for the OLD key — the address law
    writeFileSync(join(dir, "blob.bin"), Buffer.from([1, 2, 3]))
    const stale = lazyBlobStore(new MemoryBlobStore())
    stale.index(index)
    assert.equal(stale.has(bin.body.blob), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the .run sandbox is machinery, never content of the shared partition", () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-runskip-"))
  try {
    writeFileSync(join(dir, "note.md"), "kept\n")
    mkdirSync(join(dir, ".run"))
    writeFileSync(join(dir, ".run", "copy"), "#!/bin/sh\n")
    const { drafts } = treeDrafts(dir)
    const written = JSON.stringify(drafts)
    assert.match(written, /note\.md/)
    assert.ok(!written.includes(".run"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a path is a compound name — late at the root, pinned below; a missing segment states", async () => {
  const dir = grove()
  try {
    const tape = new MemoryTape()
    const { root, drafts } = treeDrafts(dir)
    const model = new ScriptedModel([
      trap("load", { name: "tree/steps/one.md" }), // the walk: bindings.tree → manifests → leaf
      trap("load", { name: "tree/steps/ghost.md" }), // a missing segment states
      say("done"),
    ])
    const processor = new Processor(tape, model)
    const port = new Port(processor)
    port.commit(drafts)
    writeRegister(processor.state().registers, { name: "tree", block: root })
    port.deliver("go")
    await processor.drain()
    const results = resultsOf(processor, tape)
    assert.equal(results.length, 2)
    assert.match(String(results[0]), /step one/) // the leaf came back through the path
    assert.match(String(results[1]), /name_unknown/)
    assert.match(String(results[1]), /path through a tree/) // the fault states the lawful tool call
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the exact bound word wins over a walk, and a re-bound root moves every path under it", async () => {
  const dir = grove()
  try {
    const tape = new MemoryTape()
    const { drafts } = treeDrafts(dir)
    // a decoy block whose address a literal slashed binding will hold
    const decoy: Draft = {
      parents: [],
      body: { kind: "data", content: [{ kind: "text", text: "the exact word" }] },
      provenance: "world",
    }
    const model = new ScriptedModel([
      trap("load", { name: "tree/ROUTINE.md" }), // decoy bound under that exact name — no walk happens
      trap("load", { name: "tree/steps/two.md" }), // the path follows the current root
      say("done"),
    ])
    const processor = new Processor(tape, model)
    const port = new Port(processor)
    port.commit(drafts)
    const [committedDecoy] = port.commit([decoy])
    assert.ok(committedDecoy !== undefined)
    // revised grove: the same path resolves differently under a new root
    writeFileSync(join(dir, "steps", "two.md"), "step two, revised", "utf8")
    const revised = treeDrafts(dir)
    port.commit(revised.drafts)
    writeRegister(processor.state().registers, { name: "tree", block: revised.root })
    writeRegister(processor.state().registers, { name: "tree/ROUTINE.md", block: committedDecoy.id })
    port.deliver("go")
    await processor.drain()
    const results = resultsOf(processor, tape)
    assert.match(String(results[0]), /the exact word/) // the literal binding heartbeat the walk
    assert.match(String(results[1]), /step two, revised/) // the path followed the current root
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
