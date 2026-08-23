import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { hashOf, canonicalBytes } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import { callsOf, decodeBlock, draftOf, encodeDraft, idOf, leavesOf, resultOf } from "../tape/block.ts"
import type { Tape } from "../tape/tape.ts"
import { TapeError, openTape, verifyRead } from "../tape/tape.ts"
import { closureOf, meet, range, reach, tips } from "../tape/closure.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { LEAF_BYTES, concatBytes, descriptorOf, payloadOf } from "../tape/blob-store.ts"
import { bundleOf, openBundle } from "../tape/bundle.ts"
import { WatchableTape } from "../tape/watch.ts"
import { MemoryBlobStore, MemoryMedium } from "../adapters/memory-storage.ts"
import { FileBlobStore, FileMedium } from "../adapters/file-storage.ts"

/** Test-side conveniences over the one streaming form: a stream drained to bytes, bytes offered as a stream, a bundle read back whole. */
const drained = async (chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> => {
  const held: Uint8Array[] = []
  for await (const chunk of chunks) held.push(chunk)
  return concatBytes(held)
}
const offered = (bytes: Uint8Array): AsyncIterable<Uint8Array> =>
  (async function* () {
    yield bytes
  })()
const encodeBundle = (records: readonly Draft[], blobs?: Pick<BlobStore, "has" | "read">): Promise<Uint8Array> => drained(bundleOf(records, blobs))
const decodeBundle = async (bytes: Uint8Array): Promise<Readonly<{ records: readonly Draft[]; leaves: Readonly<{ [leaf: string]: Uint8Array }> }>> => {
  const bundle = await openBundle(offered(bytes), 1_000_000)
  const leaves: { [leaf: string]: Uint8Array } = {}
  for await (const leaf of bundle.leaves()) leaves[leaf.leaf as string] = await drained(leaf.bytes)
  return { records: bundle.records, leaves }
}


/**
 * The tape's laws, witnessed: M1 the address is the content (idOf before,
 * hashOf after); M2 growth only; M3 every parent stands — record or leaf
 * — or the append refuses; M4 no enumeration; identical content collapses;
 * a collision witness throws; the tag is mandatory on the records of a
 * computation; leaves are chunk trees with no tombstone; closures walk
 * leaves-before-roots; bundles restate closures with zero facts of their
 * own; the watch notifies on every append with no fact of novelty.
 */

const memoryTape = (): Tape => openTape(new MemoryMedium(), new MemoryBlobStore())
const text = (s: string): Draft => draftOf({ kind: "data", content: [{ kind: "text", text: s }] }, "world")
const ghost = (c: string): Hash => ("sha256:" + c.repeat(64)) as Hash

test("M1 — the address is a function of content: idOf before the write equals the address after; identical content collapses; append never says whether it was new", () => {
  const tape = memoryTape()
  const draft = text("one")
  const before = idOf(draft)
  const a = tape.append(draft)
  const b = tape.append(draft)
  assert.equal(a, before)
  assert.equal(b, a)
  assert.deepEqual(tape.read(a)?.body, draft.body)
  // the address is the hash of the canonical bytes, nothing else
  assert.equal(a, hashOf("record", encodeDraft(draft)))
})

test("M3 — an edge points only at what is written: a missing parent refuses the append; a parent that stands admits it; a leaf stands like a record", async () => {
  const tape = memoryTape()
  assert.throws(() => tape.append(draftOf({ kind: "data", content: [{ kind: "block", block: ghost("a") }] }, "world")), (error: unknown) => error instanceof TapeError && error.code === "parents_missing" && /does not stand/.test(error.message))
  const leaf = tape.append(text("leaf"))
  const root = tape.append(draftOf({ kind: "data", content: [{ kind: "block", block: leaf }] }, "world"))
  assert.deepEqual(tape.read(root)?.parents, [leaf])
  // a chunk-tree descriptor names leaves; it appends only when they stand
  const payload = new Uint8Array(10).fill(7)
  const orphan = draftOf({ kind: "bytes", mediaType: "application/octet-stream", size: 10, chunks: [{ leaf: ghost("b"), size: 10 }] }, "world")
  assert.throws(() => tape.append(orphan), /does not stand/)
  const described = await descriptorOf(tape.leaves, [payload], "application/octet-stream", "world")
  const id = tape.append(described)
  assert.ok(tape.has(leavesOf(tape.read(id)!.body)[0] as Hash))
  assert.equal(tape.read(leavesOf(tape.read(id)!.body)[0] as Hash), undefined) // a leaf is not a record
})

test("the read law has one gate: forged bytes are never served, in a read or in the append's standing check; the same bytes pass; the collision-witness branch stays for a true sha256 collision, which no test can forge", () => {
  const medium = new MemoryMedium()
  const tape = openTape(medium, new MemoryBlobStore())
  const draft = text("x")
  const id = tape.append(draft)
  assert.equal(tape.append(draft), id) // the same bytes standing: the identity
  ;(medium as unknown as { held: Map<string, Uint8Array> }).held.set(id as string, canonicalBytes({ forged: true }))
  assert.throws(() => tape.append(draft), /no longer hash/) // corruption is the read law, not a collision
  assert.throws(() => tape.read(id), (error: unknown) => error instanceof TapeError && error.code === "read_law" && /no longer hash/.test(error.message))
  assert.throws(() => verifyRead("record", id, canonicalBytes({ forged: true })), /no longer hash/)
  // a lying medium (raw bytes that do not hash to their address) is the same case
  const lying = new Map<string, Uint8Array>()
  const liar = openTape(
    { append: (bytes) => { const h = hashOf("record", bytes); if (!lying.has(h)) lying.set(h, bytes); return h }, read: (h) => lying.get(h), has: (h) => lying.has(h) },
    new MemoryBlobStore(),
  )
  const again = liar.append(draft)
  lying.set(again as string, canonicalBytes({ other: "content" }))
  assert.throws(() => liar.append(draft), /no longer hash/)
})

test("I2 — domain separation: a leaf and a record are hashed under their own first byte, so the bytes of one never carry the name of the other — a leaf that spells a canonical record is not that record, and the record does not stand because the leaf does", () => {
  const tape = memoryTape()
  const draft = text("twin")
  const bytes = encodeDraft(draft)
  const leaf = tape.leaves.write(bytes) // the very bytes of a record, written as a leaf
  assert.notEqual(leaf, idOf(draft)) // two names: the kinds never collide
  assert.notEqual(hashOf("leaf", bytes), hashOf("record", bytes))
  assert.equal(tape.read(leaf), undefined) // the leaf is not a record
  assert.equal(tape.has(idOf(draft)), false) // and the record does not stand until it is appended as one
  assert.throws(() => tape.append(draftOf({ kind: "data", content: [{ kind: "block", block: idOf(draft) }] }, "world")), /does not stand/)
  assert.equal(tape.append(draft), idOf(draft))
  assert.throws(() => verifyRead("record", leaf, bytes), /no longer hash/) // the leaf's name does not verify as a record's
})

test("M4 — the tape exposes no enumeration: the port is append/read/has and the leaf store — no scan, no latest", () => {
  const tape = memoryTape() as unknown as Record<string, unknown>
  assert.deepEqual(Object.keys(tape).sort(), ["append", "has", "leaves", "read"])
  assert.equal("scan" in tape, false)
})

test("the tag is mandatory on the records of a computation: input/output/result without a canonical tag are not records; data and bytes carry none", () => {
  const tape = memoryTape()
  const genesis = tape.append(text("genesis"))
  const output = draftOf({ kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "hi" }] }, tag: genesis, base: genesis }, "model", genesis)
  const id = tape.append(output)
  assert.ok(tape.read(id)?.parents.includes(genesis)) // the tag is a parent by the closure law
  // the same record without its tag is not a record
  const untagged = canonicalBytes({ parents: [genesis], body: { kind: "output", completion: { stop: "halt", content: [] }, base: genesis }, provenance: "model" })
  assert.equal(decodeBlock(hashOf("record", untagged), untagged), undefined)
  const malformed = canonicalBytes({ parents: [], body: { kind: "input", content: [], tag: "not-an-address" }, provenance: "world" })
  assert.equal(decodeBlock(hashOf("record", malformed), malformed), undefined)
  // a result pairs with its call and names its computation
  const call = tape.append(draftOf({ kind: "output", completion: { stop: "halt", content: [], call: { tool: "spawn", args: {} } }, tag: genesis, base: genesis }, "model", id))
  const result = resultOf(call, genesis, [{ kind: "text", text: "done" }])
  assert.deepEqual(result.parents, [call, genesis])
  const block = tape.read(tape.append(result))
  assert.equal(block?.body.kind, "result")
  const callBlock = tape.read(call)
  assert.equal(callBlock?.body.kind, "output")
  if (callBlock?.body.kind === "output") assert.deepEqual(callsOf(callBlock.body.completion), [{ tool: "spawn", args: {} }])
})

test("leaves — a payload is a chunk tree under one address law: cut at LEAF_BYTES, read back whole and streamed; no tombstone exists", async () => {
  const tape = memoryTape()
  const payload = new Uint8Array(LEAF_BYTES * 2 + 17)
  for (let at = 0; at < payload.length; at += 1) payload[at] = at % 251
  const described = await descriptorOf(tape.leaves, [payload], "application/octet-stream", "world")
  assert.equal(described.body.kind, "bytes")
  if (described.body.kind !== "bytes") return
  assert.equal(described.body.chunks.length, 3)
  assert.deepEqual(described.body.chunks.map((c) => c.size), [LEAF_BYTES, LEAF_BYTES, 17])
  assert.equal(described.body.size, payload.length)
  assert.deepEqual(described.parents, described.body.chunks.map((c) => c.leaf)) // leaves are parents
  const id = tape.append(described)
  assert.deepEqual(concatBytes([...payloadOf(tape.leaves, tape.read(id)!.body as never)]), payload)
  const streamed = [...payloadOf(tape.leaves, tape.read(id)!.body as never)]
  assert.deepEqual(streamed.map((p) => p.length), [LEAF_BYTES, LEAF_BYTES, 17]) // leaf by leaf — the stream's granularity
  // the one composer cuts the same leaves whatever the chunking of the incoming pieces
  const pieces = [payload.subarray(0, 1000), payload.subarray(1000, LEAF_BYTES + 5), payload.subarray(LEAF_BYTES + 5)]
  const viaStream = await descriptorOf(tape.leaves, (async function* () { for (const p of pieces) yield p })(), "application/octet-stream", "world")
  assert.equal(idOf(viaStream), idOf(described))
  // the leaf store knows no tombstone and no range: write/read/has and nothing that forgets
  assert.deepEqual(Object.getOwnPropertyNames(Object.getPrototypeOf(tape.leaves)).filter((n) => n !== "constructor").sort(), ["has", "read", "write"])
})

test("closure — leaves before roots; reach; tips; range base..head; meet — one walk each, no state", () => {
  const tape = memoryTape()
  const a = tape.append(text("a"))
  const b = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "b" }] }, "world", a))
  const c = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "c" }] }, "world", b))
  const d = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "d" }] }, "world", b)) // a sibling of c
  const merged = tape.append(draftOf({ kind: "data", content: [{ kind: "text", text: "m" }] }, "world", c, d))
  assert.deepEqual(closureOf(tape.read, [merged]).map((x) => x.id), [a, b, c, d, merged])
  assert.deepEqual([...reach(tape.read, c)], [a, b, c])
  assert.deepEqual(tips(tape.read, [a, b, c, d]), [c, d])
  assert.deepEqual(tips(tape.read, [merged, c]), [merged])
  assert.deepEqual(range(tape.read, [b], [merged]).map((x) => x.id), [c, d, merged])
  assert.deepEqual(range(tape.read, [merged], [merged]), [])
  assert.deepEqual(meet(tape.read, c, d), [b])
  assert.deepEqual(meet(tape.read, merged, c), [c])
})

test("bundle — a closure restated with zero facts of its own: records leaves-before-roots, then the leaves; a reorder, a repeat or a flipped byte is undecodable", async () => {
  const tape = memoryTape()
  const payload = new Uint8Array(300).fill(3)
  const described = await descriptorOf(tape.leaves, [payload], "image/png", "world")
  const leaf = text("leaf")
  const root = draftOf({ kind: "data", content: [{ kind: "block", block: idOf(leaf) }, { kind: "block", block: idOf(described) }] }, "world")
  const bytes = await encodeBundle([leaf, described, root], tape.leaves)
  const decoded = await decodeBundle(bytes)
  assert.deepEqual(decoded.records.map(idOf), [idOf(leaf), idOf(described), idOf(root)])
  assert.deepEqual(Object.keys(decoded.leaves), described.body.kind === "bytes" ? described.body.chunks.map((c) => c.leaf as string) : [])
  // the receiver appends the leaves first, then the records — M3 at the far end
  const other = memoryTape()
  for (const [hash, held] of Object.entries(decoded.leaves)) assert.equal(other.leaves.write(held), hash)
  for (const record of decoded.records) other.append(record)
  assert.deepEqual(concatBytes([...payloadOf(other.leaves, other.read(idOf(described))!.body as never)]), payload)
  // the form refuses a child before its parent and a repeated record
  await assert.rejects(openBundle((async function* () { yield await encodeBundle([root, leaf]) })(), 1_000_000), /leaves before roots/)
  await assert.rejects(openBundle((async function* () { yield await encodeBundle([leaf, leaf, root]) })(), 1_000_000), /repeats a record/)
  // a flipped byte is not a record
  const torn = bytes.slice()
  torn[2] = torn[2] === 0x61 ? 0x62 : 0x61
  await assert.rejects(openBundle((async function* () { yield torn })(), 1_000_000), /not a record|not the record's canonical bytes/)
})

test("the watchable tape notifies on every append — the address only, no fact of novelty, no writer", () => {
  const tape = new WatchableTape(memoryTape())
  const seen: Hash[] = []
  const stop = tape.watch((hash) => seen.push(hash))
  const id = tape.append(text("w"))
  tape.append(text("w")) // the repeat notifies too — monotone predicates do not mind
  assert.deepEqual(seen, [id, id])
  stop()
  tape.append(text("after"))
  assert.equal(seen.length, 2)
  assert.equal(tape.read(id)?.body.kind, "data")
  assert.ok(tape.has(id))
})

test("the file media keep the same laws: a log of canonical lines indexed by address on boot, one file per leaf; no order is exposed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "berry-tape-"))
  try {
    const first = openTape(new FileMedium(dir), new FileBlobStore(join(dir, "leaves")))
    const a = first.append(text("a"))
    const described = await descriptorOf(first.leaves, [new Uint8Array([1, 2, 3])], "application/octet-stream", "world")
    const d = first.append(described)
    assert.throws(() => first.append(draftOf({ kind: "data", content: [{ kind: "block", block: ghost("c") }] }, "world")), /does not stand/)
    // reopen: the boot scan rebuilds the index, the laws hold, nothing enumerates
    const again = openTape(new FileMedium(dir), new FileBlobStore(join(dir, "leaves")))
    assert.deepEqual(again.read(a)?.body, text("a").body)
    assert.deepEqual(concatBytes([...payloadOf(again.leaves, again.read(d)!.body as never)]), new Uint8Array([1, 2, 3]))
    assert.equal(again.append(text("a")), a)
    assert.equal("scan" in (again as unknown as Record<string, unknown>), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
