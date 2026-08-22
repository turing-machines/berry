import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import { contentOfBody, draftOf } from "../tape/block.ts"
import { openTape } from "../tape/tape.ts"
import type { BlockReader } from "../tape/closure.ts"
import { reach } from "../tape/closure.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import type { RefStore } from "../processor/ref.ts"
import { createProcessor } from "../processor/processor.ts"
import { handleOf } from "../processor/handles.ts"
import { TREE_TOOL, isPlainSegment, manifestOf, treeOf, treeStore, walk } from "../world/tree.ts"
import { LEAF_CEILING, SYSTEM_FILE, checkout, diskLeaves, mountDisk, treeDrafts } from "../world/disk.ts"
import { openMachine } from "../machine.ts"
import { mediaTypeOfPath } from "../server/wire.ts"

/**
 * Trees and the disk, witnessed: the manifest convention (one composer,
 * one reader, one walk; names plain, every child a typed edge); a
 * directory folds into a closure — leaves before roots, idempotent, a
 * changed leaf costs exactly its path; a payload rides as a descriptor
 * over the disk's own leaves — indexed, never copied, verified on read;
 * `load { handle, path }` walks from a visible root; the window shows no
 * raw address and the names inside a loaded tree are visible; a machine
 * is born from the seed with its genesis naming the disk, a restart
 * restores the line, and a changed disk births a new line that names
 * the old head.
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

/** A tree read whole through the walk: path → the leaf's text (a payload reads as ""). */
const readTree = (read: BlockReader, root: Hash, prefix = ""): Readonly<{ [path: string]: string }> => {
  const block = read(root)
  assert.ok(block !== undefined, `missing record ${root}`)
  const manifest = manifestOf(block.body)
  if (manifest === undefined) return { [prefix]: contentOfBody(block.body).map((part) => (part.kind === "text" ? part.text : "")).join("") }
  const out: { [path: string]: string } = {}
  for (const [name, address] of Object.entries(manifest)) Object.assign(out, readTree(read, address, prefix === "" ? name : `${prefix}/${name}`))
  return out
}

const rig = () => {
  const medium = new MemoryMedium()
  const inner = new MemoryBlobStore()
  const leaves = diskLeaves(inner)
  const tape = openTape(medium, leaves)
  const count = (): number => (medium as unknown as { held: Map<string, Uint8Array> }).held.size
  return { tape, leaves, inner, count }
}

test("the manifest convention: one composer (sorted names, every child a typed edge), one reader (anything else is no tree), one walk", () => {
  const { tape } = rig()
  const a = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "a" }] }, "world"))
  const b = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "b" }] }, "world"))
  const inner = tape.append(treeOf({ "b.md": b }))
  const root = tape.append(treeOf({ "z.md": a, sub: inner, "a.md": a }))
  const block = tape.read(root)!
  assert.deepEqual(Object.keys(manifestOf(block.body)!), ["a.md", "sub", "z.md"]) // sorted — the form is canonical
  assert.deepEqual(new Set(block.parents), new Set([a, inner])) // the children are parents: the closure law carries the subtree
  assert.equal(walk(tape.read, root, "sub/b.md"), b)
  assert.equal(walk(tape.read, root, "/a.md/"), a)
  assert.equal(walk(tape.read, root, ""), root)
  assert.equal(walk(tape.read, root, "sub/ghost.md"), undefined)
  assert.equal(walk(tape.read, root, "a.md/deeper"), undefined) // a leaf is no tree
  // not a tree: a name that is not a plain segment; a json without its typed edges
  assert.throws(() => treeOf({ "../escape": a }), /plain segment/)
  for (const name of ["", ".", "..", "a/b", "a\\b"]) assert.equal(isPlainSegment(name), false)
  const evil = tape.append(draftOf({ kind: "data", content: [{ kind: "json", value: { tree: { "../escape": a } } }, { kind: "block", block: a }] }, "world"))
  assert.equal(manifestOf(tape.read(evil)!.body), undefined)
  const untyped = tape.append(draftOf({ kind: "data", content: [{ kind: "json", value: { tree: { "a.md": a } } }] }, "world"))
  assert.equal(manifestOf(tape.read(untyped)!.body), undefined)
})

test("a directory folds into a closure — leaves before roots, quiet, idempotent; a changed leaf costs exactly its path; machinery and symlinks are not content", async () => {
  const dir = grove()
  try {
    mkdirSync(join(dir, ".run"))
    writeFileSync(join(dir, ".run", "copy"), "#!/bin/sh\n")
    symlinkSync(dir, join(dir, "loop"), "dir") // an alias would loop the walk — never this tree's content
    const { tape, leaves, count } = rig()
    const root = await mountDisk(tape, dir, leaves, mediaTypeOfPath)
    assert.deepEqual(readTree(tape.read, root), {
      "ROUTINE.md": "# researcher\nread widely.",
      "steps/one.md": "step one",
      "steps/two.md": "step two",
      "steps/deep/three.md": "step three",
    })
    assert.equal(reach(tape.read, root).size, count()) // the closure IS the tape's content: nothing else was written
    assert.ok(!JSON.stringify([...reach(tape.read, root)].map((hash) => tape.read(hash)?.body)).includes(".run"))
    // idempotent: a second mount adds nothing and keeps the root
    const before = count()
    assert.equal(await mountDisk(tape, dir, leaves, mediaTypeOfPath), root)
    assert.equal(count(), before)
    // a changed leaf costs exactly its path: leaf, deep, steps, root
    writeFileSync(join(dir, "steps", "deep", "three.md"), "step three, revised", "utf8")
    const revised = await mountDisk(tape, dir, leaves, mediaTypeOfPath)
    assert.notEqual(revised, root)
    assert.equal(count(), before + 4)
    assert.equal(walk(tape.read, root, "steps/one.md"), walk(tape.read, revised, "steps/one.md")) // the unchanged path is shared
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("checkout — the fold run backwards: a tree lays itself onto a disk as folders and files, text leaves and payloads alike, and folds back to the very same root", async () => {
  const dir = grove()
  const out = mkdtempSync(join(tmpdir(), "berry-out-"))
  try {
    writeFileSync(join(dir, "steps", "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))
    const { tape, leaves } = rig()
    const root = await mountDisk(tape, dir, leaves, mediaTypeOfPath)
    assert.equal(checkout(tape.read, tape.leaves, root, out), 5)
    assert.equal(readFileSync(join(out, "steps", "deep", "three.md"), "utf8"), "step three")
    assert.deepEqual([...readFileSync(join(out, "steps", "shot.png"))], [0x89, 0x50, 0x4e, 0x47, 0x0d])
    const again = rig()
    assert.equal(await mountDisk(again.tape, out, again.leaves, mediaTypeOfPath), root) // the same files, the same root
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
  }
})

test("a payload file rides as a descriptor over the disk's own leaves — the type is the name's declaration, the leaves are indexed and never copied, a read verifies and keeps, a changed file cannot answer for the old name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-bin-"))
  try {
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0xff, 0x00, 0xc3, 0x28]))
    writeFileSync(join(dir, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))
    writeFileSync(join(dir, "big.txt"), "a".repeat(LEAF_CEILING + 1), "utf8") // words over the ceiling are a payload too
    const { tape, leaves, inner } = rig()
    const { drafts } = await treeDrafts(dir, leaves, mediaTypeOfPath)
    const descriptors = drafts.filter((held) => held.body.kind === "bytes")
    assert.deepEqual(descriptors.map((held) => (held.body.kind === "bytes" ? held.body.mediaType : "")).sort(), ["application/octet-stream", "image/png", "text/plain; charset=utf-8"])
    const bin = descriptors.find((held) => held.body.kind === "bytes" && held.body.mediaType === "application/octet-stream")!
    assert.ok(bin.body.kind === "bytes")
    const leaf = bin.body.chunks[0]!.leaf
    assert.equal(inner.has(leaf), false) // nothing copied at the walk
    assert.equal(leaves.has(leaf), true) // but the leaf stands (M3 at the descriptor's append)
    const root = await mountDisk(tape, dir, leaves, mediaTypeOfPath)
    assert.ok(tape.has(leaf))
    assert.deepEqual([...leaves.read(leaf)], [0xff, 0x00, 0xc3, 0x28]) // the read serves the slice, verified
    assert.equal(inner.has(leaf), true) // and keeps it from then on
    // a changed file cannot answer for the old name
    const png = descriptors.find((held) => held.body.kind === "bytes" && held.body.mediaType === "image/png")!
    assert.ok(png.body.kind === "bytes")
    const pngLeaf = png.body.chunks[0]!.leaf
    writeFileSync(join(dir, "shot.png"), Buffer.from([1, 2, 3]))
    assert.equal(leaves.has(pngLeaf), false) // the bond broke
    assert.throws(() => leaves.read(pngLeaf), /no longer hash|unknown leaf/)
    void root
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A deterministic oracle over the windows it is shown. */
const scripted = (table: (context: Context, turn: number) => Completion): Model & { seen: Context[] } => {
  const model = {
    seen: [] as Context[],
    async complete(context: Context): Promise<Completion> {
      model.seen.push(context)
      return table(context, model.seen.length)
    },
  }
  return model
}
const memoryRef = (): RefStore => {
  let held: Hash | undefined
  return { read: () => held, write: (hash) => void (held = hash) }
}
const say = (text: string): Completion => ({ stop: "halt", content: [{ kind: "text", text }] })
const load = (args: Readonly<{ [key: string]: string }>): Completion => ({ stop: "halt", content: [{ kind: "text", text: "reading" }], call: { tool: "load", args } })
const lastTool = (context: Context): string => [...context.messages].reverse().find((m) => m.role === "tool")?.blocks.map((b) => (b.type === "tool_result" ? b.content : "")).join("") ?? ""

test("the genesis names the disk: its root is visible in the system text as a handle; `load { handle, path }` walks from it through the world's walk; a path that names nothing is refused; the names inside a loaded tree render as handles and are visible", async () => {
  const dir = grove()
  try {
    const { tape, leaves } = rig()
    const root = await mountDisk(tape, dir, leaves, mediaTypeOfPath)
    const handleIn = (text: string): string | undefined => /\[(#[0-9a-f]{12,64}) data/.exec(text)?.[1]
    const model = scripted((context, turn) => {
      const disk = handleIn(context.system) ?? "#000000000000"
      if (turn === 1) return load({ handle: disk, path: "steps/deep/three.md" }) // the path walks the tree
      if (turn === 2) return load({ handle: disk, path: "steps/ghost.md" }) // a path that names nothing
      if (turn === 3) return load({ handle: disk }) // the tree itself: its manifest, children as handles
      if (turn === 4) return load({ handle: /"steps":"(#[0-9a-f]{12,64})"/.exec(lastTool(context))?.[1] ?? "#000000000000" }) // a name rendered inside the loaded tree
      if (turn === 5) return load({ handle: /"one\.md":"(#[0-9a-f]{12,64})"/.exec(lastTool(context))?.[1] ?? "#000000000000" })
      return say("done")
    })
    const processor = createProcessor({ tape, ref: memoryRef(), model, tools: [], walk })
    const genesis = processor.genesis([{ kind: "text", text: "you are a test machine; your disk: " }, { kind: "block", block: root }])
    const first = processor.compile(genesis)
    assert.match(first.system, /your disk: \[#[0-9a-f]{12} data \d+ch\]$/) // the system block's names render as handles…
    assert.equal(first.handles.get(handleOf(root)), root) // …and are visible
    await processor.run(genesis, { handlers: {}, budget: 12 })
    assert.equal(model.seen.length, 6)
    assert.match(lastTool(model.seen[1] as Context), /step three/) // the path's leaf arrived
    assert.match(lastTool(model.seen[2] as Context), /invisible_reference/) // the ghost was refused
    assert.match(lastTool(model.seen[3] as Context), /"tree":\{"ROUTINE\.md":"#[0-9a-f]{12}","steps":"#[0-9a-f]{12}"\}/) // no raw address in the window
    assert.match(lastTool(model.seen[4] as Context), /"one\.md":"#[0-9a-f]{12}"/) // the child tree, reached by a name the loaded tree rendered
    assert.match(lastTool(model.seen[5] as Context), /step one/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("birth from the seed: a new machine copies the seed into its disk and its genesis names the disk; a restart restores the line; a changed disk births a new line that names the old head", async () => {
  const seed = mkdtempSync(join(tmpdir(), "berry-seed-"))
  const dir = mkdtempSync(join(tmpdir(), "berry-machine-"))
  try {
    writeFileSync(join(seed, SYSTEM_FILE), "You are a seed-born test machine.", "utf8")
    mkdirSync(join(seed, "routines"))
    writeFileSync(join(seed, "routines", "x.md"), "do x", "utf8")
    const options = { dir, seed, modelName: "gpt-4o-mini", budget: 4, httpMs: 1000, inlineLimit: 1000, env: { OPENROUTER_API_KEY: "test-key" } }
    const born = await openMachine(options)
    assert.equal(born.port.boot, "born")
    assert.ok(existsSync(join(dir, "disk", "routines", "x.md"))) // the seed copied into the machine's own disk
    const genesis = born.tape.read(born.port.registers.tag)!
    assert.deepEqual(contentOfBody(genesis.body).find((part) => part.kind === "block"), { kind: "block", block: born.disk }) // the genesis names the disk
    const sight = born.processor.compile(born.port.registers)
    assert.match(sight.system, /^You are a seed-born test machine\./)
    assert.equal(sight.handles.get(handleOf(born.disk)), born.disk)
    assert.equal(walk(born.tape.read, born.disk, "routines/x.md") !== undefined, true)
    // a restart restores the very line
    const again = await openMachine(options)
    assert.equal(again.port.boot, "restored")
    assert.deepEqual(again.port.registers, born.port.registers)
    // the seed is never shared: the machine edits its own disk, and a changed disk is a new line
    writeFileSync(join(dir, "disk", SYSTEM_FILE), "You are the same machine, reborn.", "utf8")
    const reborn = await openMachine(options)
    assert.equal(reborn.port.boot, "reborn")
    assert.notEqual(reborn.port.registers.tag, born.port.registers.tag)
    assert.equal(readFileSync(join(seed, SYSTEM_FILE), "utf8"), "You are a seed-born test machine.")
    const rebirth = born.tape.read(reborn.port.registers.tag) ?? reborn.tape.read(reborn.port.registers.tag)!
    const named = contentOfBody(rebirth.body).flatMap((part) => (part.kind === "block" ? [part.block] : []))
    assert.deepEqual(named, [reborn.disk, born.port.registers.head]) // the new disk, and the chain it ran before
    assert.match(reborn.processor.compile(reborn.port.registers).system, /^You are the same machine, reborn\./)
    // and the rebirth is the durable root: a fourth power-on restores it
    const kept = await openMachine(options)
    assert.equal(kept.port.boot, "restored")
    assert.deepEqual(kept.port.registers, reborn.port.registers)
  } finally {
    rmSync(seed, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the model composes a tree of records it can see (`tree`): a name that is not a segment or a value that is not a visible handle is refused, the tree stands before the pair that names it, and it reads back as a tree the model can walk", async () => {
  const { tape } = rig()
  let stored: string | undefined // the stored record's handle, as the store's pair showed it
  const model = scripted((context, turn) => {
    if (turn === 2) stored = /\[(#[0-9a-f]{12}) data/.exec(lastTool(context))?.[1]
    if (turn === 1) return { stop: "halt", content: [{ kind: "text", text: "keep" }], call: { tool: "store", args: { text: "the plan" } } }
    if (turn === 2) return { stop: "halt", content: [{ kind: "text", text: "shelve" }], call: { tool: "tree", args: { tree: { "plan.md": stored ?? "#000000000000", "../escape": stored ?? "#000000000000" } } } }
    if (turn === 3) return { stop: "halt", content: [{ kind: "text", text: "shelve" }], call: { tool: "tree", args: { tree: { "plan.md": stored ?? "#000000000000" } } } }
    if (turn === 4) return load({ handle: /\[(#[0-9a-f]{12}) data/.exec(lastTool(context))?.[1] ?? "#000000000000", path: "plan.md" })
    return say(lastTool(context).includes("the plan") ? "shelved" : "lost")
  })
  const processor = createProcessor({ tape, ref: memoryRef(), model, tools: [TREE_TOOL], walk })
  const end = await processor.run(processor.genesis([{ kind: "text", text: "sys" }]), { handlers: { tree: treeStore }, budget: 10 })
  assert.match(lastTool(model.seen[2] as Context), /tree_invalid/) // "../escape" is no name
  assert.match(lastTool(model.seen[3] as Context), /\[#[0-9a-f]{12} data/) // the tree's handle came back in the pair
  assert.match(lastTool(model.seen[4] as Context), /the plan/) // and the path walked into it
  assert.deepEqual((tape.read(end.head)!.body as { completion: Completion }).completion.content[0], { kind: "text", text: "shelved" })
})

