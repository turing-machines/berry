import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { contentOfBody, draftOf } from "../tape/block.ts"
import type { Tape } from "../tape/tape.ts"
import { openTape } from "../tape/tape.ts"
import type { BlockReader } from "../tape/closure.ts"
import { reach } from "../tape/closure.ts"
import { bundleOf } from "../tape/bundle.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import { concatBytes } from "../tape/blob-store.ts"
import { entriesOf, isPlainSegment, treeOf } from "../tape/tree.ts"
import { LEAF_CEILING, checkout, mappedLeaves, treeDrafts } from "../scripts/directory.ts"
import { importBundle } from "../world/bundle.ts"
import { mediaTypeOfPath } from "../server/wire.ts"

/**
 * The directory as a closure, witnessed — the shell utility outside the
 * machine (scripts/directory.ts) and the one road in (world/bundle.ts):
 * the tree form (one composer, one reader; names plain, every child a
 * typed edge); a directory folds into a closure whose byte form — the
 * bundle — the machine's memory takes in by the import law: leaves before
 * roots, idempotent, a changed leaf costs exactly its path, machinery and
 * symlinks never content; a payload rides as a descriptor whose leaves
 * travel in the bundle and stand in the machine's leaf store after the
 * import; checkout lays a tree back into a directory and the same files
 * fold to the very same root.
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

/** A tree read whole through its entries: path → the leaf's text (a payload reads as ""). */
const readTree = (read: BlockReader, root: Hash, prefix = ""): Readonly<{ [path: string]: string }> => {
  const block = read(root)
  assert.ok(block !== undefined, `missing record ${root}`)
  const entries = entriesOf(block.body)
  if (entries === undefined) return { [prefix]: contentOfBody(block.body).map((part) => (part.kind === "text" ? part.text : "")).join("") }
  const out: { [path: string]: string } = {}
  for (const [name, address] of Object.entries(entries)) Object.assign(out, readTree(read, address, prefix === "" ? name : `${prefix}/${name}`))
  return out
}

const rig = () => {
  const medium = new MemoryMedium()
  const tape = openTape(medium, new MemoryBlobStore())
  const count = (): number => (medium as unknown as { held: Map<string, Uint8Array> }).held.size
  return { tape, count }
}

/** The utility's road: a directory folded — its leaves mapped onto the files — and the bundle STREAMED from the fold (a fresh stream per call). */
const folded = async (dir: string): Promise<Readonly<{ root: Hash; bundle: () => AsyncIterable<Uint8Array>; descriptors: number }>> => {
  const leaves = mappedLeaves()
  const { root, drafts } = await treeDrafts(dir, leaves, mediaTypeOfPath)
  return { root, bundle: () => bundleOf(drafts, leaves), descriptors: drafts.filter((held) => held.body.kind === "bytes").length }
}

/** The machine's road: the bundle streamed into the tape by the import law; answers the root (the bundle's last record). */
const taken = async (tape: Tape, bundle: AsyncIterable<Uint8Array>): Promise<Hash> => (await importBundle(tape, bundle, 1_000_000)).at(-1) as Hash

/** Test-side: a stream drained to bytes, bytes offered as a stream — to tamper with a bundle in between. */
const drained = async (chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
  const held: Uint8Array[] = []
  for await (const chunk of chunks) held.push(chunk)
  return concatBytes(held)
}
const offered = (bytes: Uint8Array): AsyncIterable<Uint8Array> =>
  (async function* () {
    yield bytes
  })()

test("the tree form: one composer (sorted names, every child a typed edge), one reader (anything else is no tree)", () => {
  const { tape } = rig()
  const a = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "a" }] }, "world"))
  const b = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "b" }] }, "world"))
  const inner = tape.append(treeOf({ "b.md": b }))
  const root = tape.append(treeOf({ "z.md": a, sub: inner, "a.md": a }))
  const block = tape.read(root)!
  assert.deepEqual(Object.keys(entriesOf(block.body)!), ["a.md", "sub", "z.md"]) // sorted — the form is canonical
  assert.deepEqual(new Set(block.parents), new Set([a, inner])) // the children are parents: the closure law carries the subtree
  assert.equal(entriesOf(tape.read(entriesOf(block.body)!["sub"] as Hash)!.body)!["b.md"], b) // a child is reached by its address, one read per hop
  assert.equal(entriesOf(tape.read(a)!.body), undefined) // a leaf is no tree
  // not a tree: a name that is not a plain segment; a json without its typed edges
  assert.throws(() => treeOf({ "../escape": a }), /plain segment/)
  for (const name of ["", ".", "..", "a/b", "a\\b"]) assert.equal(isPlainSegment(name), false)
  const evil = tape.append(draftOf({ kind: "data", content: [{ kind: "json", value: { tree: { "../escape": a } } }, { kind: "block", block: a }] }, "world"))
  assert.equal(entriesOf(tape.read(evil)!.body), undefined)
  const untyped = tape.append(draftOf({ kind: "data", content: [{ kind: "json", value: { tree: { "a.md": a } } }] }, "world"))
  assert.equal(entriesOf(tape.read(untyped)!.body), undefined)
})

test("a directory folds into a closure and enters the tape as a bundle — leaves before roots, quiet, idempotent; a changed leaf costs exactly its path; machinery and symlinks are not content", async () => {
  const dir = grove()
  try {
    mkdirSync(join(dir, ".run"))
    writeFileSync(join(dir, ".run", "copy"), "#!/bin/sh\n")
    symlinkSync(dir, join(dir, "loop"), "dir") // an alias would loop the fold — never this tree's content
    const { tape, count } = rig()
    const first = await folded(dir)
    const root = await taken(tape, first.bundle())
    assert.equal(root, first.root) // the bundle's last record is the root the fold named
    assert.deepEqual(readTree(tape.read, root), {
      "ROUTINE.md": "# researcher\nread widely.",
      "steps/one.md": "step one",
      "steps/two.md": "step two",
      "steps/deep/three.md": "step three",
    })
    assert.equal(reach(tape.read, root).size, count()) // the closure IS the tape's content: nothing else was written
    assert.ok(!JSON.stringify([...reach(tape.read, root)].map((hash) => tape.read(hash)?.body)).includes(".run"))
    // idempotent: the same bundle taken again adds nothing and keeps the root
    const before = count()
    assert.equal(await taken(tape, (await folded(dir)).bundle()), root)
    assert.equal(count(), before)
    // a changed leaf costs exactly its path: leaf, deep, steps, root
    writeFileSync(join(dir, "steps", "deep", "three.md"), "step three, revised", "utf8")
    const revised = await taken(tape, (await folded(dir)).bundle())
    assert.notEqual(revised, root)
    assert.equal(count(), before + 4)
    const stepsOf = (tree: Hash): Hash => entriesOf(tape.read(entriesOf(tape.read(tree)!.body)!["steps"] as Hash)!.body)!["one.md"] as Hash
    assert.equal(stepsOf(root), stepsOf(revised)) // the unchanged path is shared
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("checkout — the fold run backwards: a tree lays itself into a directory as folders and files, text leaves and payloads alike, and folds back to the very same root", async () => {
  const dir = grove()
  const out = mkdtempSync(join(tmpdir(), "berry-out-"))
  try {
    writeFileSync(join(dir, "steps", "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))
    const { tape } = rig()
    const root = await taken(tape, (await folded(dir)).bundle())
    assert.equal(checkout(tape.read, tape.leaves, root, out), 5)
    assert.equal(readFileSync(join(out, "steps", "deep", "three.md"), "utf8"), "step three")
    assert.deepEqual([...readFileSync(join(out, "steps", "shot.png"))], [0x89, 0x50, 0x4e, 0x47, 0x0d])
    assert.equal((await folded(out)).root, root) // the same files, the same root
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
  }
})

test("a payload file rides as a descriptor — the type is the name's declaration, words over the ceiling are a payload too — and its leaves travel in the bundle and stand in the machine's leaf store after the import, verified by their own hashes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-bin-"))
  try {
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0xff, 0x00, 0xc3, 0x28]))
    writeFileSync(join(dir, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))
    writeFileSync(join(dir, "big.txt"), "a".repeat(LEAF_CEILING + 1), "utf8")
    const { root, bundle, descriptors } = await folded(dir)
    assert.equal(descriptors, 3)
    const { tape } = rig()
    assert.equal(await taken(tape, bundle()), root)
    const types: string[] = []
    for (const hash of reach(tape.read, root)) {
      const block = tape.read(hash)!
      if (block.body.kind !== "bytes") continue
      types.push(block.body.mediaType)
      for (const chunk of block.body.chunks) assert.ok(tape.leaves.has(chunk.leaf)) // the leaves came with the bundle
      if (block.body.mediaType === "application/octet-stream") assert.deepEqual([...tape.leaves.read(block.body.chunks[0]!.leaf)], [0xff, 0x00, 0xc3, 0x28])
    }
    assert.deepEqual(types.sort(), ["application/octet-stream", "image/png", "text/plain; charset=utf-8"])
    // a bundle whose leaf was tampered with is refused whole: nothing committed
    const broken = await drained(bundle())
    const at = Buffer.from(broken).lastIndexOf(Buffer.from([0xff, 0x00, 0xc3, 0x28]))
    broken[at] = 0x00
    const fresh = rig()
    await assert.rejects(importBundle(fresh.tape, offered(broken), 1_000_000), /does not hash to its address|undecodable/)
    assert.equal(fresh.count(), 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
