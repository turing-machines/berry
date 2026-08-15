import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import type { JsonValue } from "../../core/json.ts"
import {
  ADAPTER_KIND,
  adapterProvenance,
  Block,
  MACHINE_KIND,
  machineProvenance,
  MESSAGE_TYPE,
  MODEL_KIND,
  modelProvenance,
  PROCESS_KIND,
  processProvenance,
  decodeProvenance,
} from "../../core/block.ts"
import { CODEC } from "../../core/codec.ts"
import { blockTypeFrom } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"

const provenance = { kind: "machine", data: null }

const someBlock = (payload: JsonValue): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents: [] })

const asCandidate = (block: Block): JsonValue =>
  ({ id: block.id, type: block.type, payload: block.payload, provenance: block.provenance, parents: [...block.parents] }) as JsonValue

test("§2.4 id is a verified derived value: create mints it, verify recomputes it", () => {
  const block = someBlock({ role: "user", parts: [{ kind: "text", text: "hi" }] })
  const verified = Block.verify(asCandidate(block))
  assert.equal(verified.id, block.id)
})

test("§2.2 admission recomputes the hash and faults on mismatch", () => {
  const block = someBlock("original")
  const tampered = { ...(asCandidate(block) as object), payload: "tampered" } as JsonValue
  assert.throws(() => Block.verify(tampered), (e: unknown) => isFault(e) && e.fault.code === "block_id_mismatch")
})

test("§4.3 the constructor skips exact duplicate parent IDs only, preserving order", () => {
  const a = someBlock("a")
  const b = someBlock("b")
  const child = Block.create({ type: MESSAGE_TYPE, payload: "c", provenance, parents: [a.id, b.id, a.id] })
  assert.deepEqual([...child.parents], [a.id, b.id])
})

test("§4.3 admission validates the parent list but never rewrites it", () => {
  const a = someBlock("a")
  const dup = {
    id: CODEC.blockId({ type: "message", payload: "c", provenance, parents: [a.id, a.id] }),
    type: "message",
    payload: "c",
    provenance,
    parents: [a.id, a.id],
  } as JsonValue
  assert.throws(() => Block.verify(dup), (e: unknown) => isFault(e) && e.fault.code === "block_parents_duplicate")
})

test("§3.4 core validates only the provenance envelope; unknown kinds ride as metadata", () => {
  assert.deepEqual(decodeProvenance({ kind: "otherworld", data: { x: 1 } }), { kind: "otherworld", data: { x: 1 } })
  for (const bad of [null, "machine", { kind: "machine" }, { kind: 1, data: null }, { kind: "m", data: null, extra: 1 }]) {
    assert.throws(() => decodeProvenance(bad as never), (e: unknown) => isFault(e) && e.fault.code === "provenance_invalid")
  }
})

test("§3.1 the block type set is open: unknown types are transportable", () => {
  const block = Block.create({ type: blockTypeFrom("custom"), payload: { anything: true }, provenance, parents: [] })
  assert.equal(Block.verify(asCandidate(block)).id, block.id)
})

test("§2.3 the codec version bounds the encoded block size — larger payloads are blobs", () => {
  const oversized = "x".repeat(CODEC.maxEncodedBlockBytes + 1)
  assert.throws(() => someBlock(oversized), (e: unknown) => isFault(e) && e.fault.code === "block_too_large")
})

test("§4.6 stored blocks are immutable: instances are frozen", () => {
  const block = someBlock("still")
  assert.throws(() => Object.assign(block, { payload: "moved" }))
  assert.throws(() => (block.parents as unknown as string[]).push("x"))
})

test("§4.6 every hashed field is immutable IN FACT: payload and provenance.data interiors freeze at minting", () => {
  // A later mutation of any hashed interior would silently diverge from
  // the already-minted id — the payload froze from day one; provenance
  // once rode raw, the same divergence one field over.
  const payload = { role: "user", parts: [{ kind: "text", text: "held" }] }
  const data = { via: "http", name: "letter.txt" }
  const block = Block.create({ type: MESSAGE_TYPE, payload, provenance: { kind: "adapter", data }, parents: [] })
  const parts = (block.payload as { parts: { text: string }[] }).parts
  assert.throws(() => {
    parts[0]!.text = "moved"
  })
  const held = block.provenance.data as { via: string }
  assert.throws(() => {
    held.via = "smuggled"
  })
})

test("§3.4 the provenance constructors mint the canonical kinds — no free literal anywhere", () => {
  assert.deepEqual(machineProvenance("seed"), { kind: "machine", data: { op: "seed" } })
  assert.deepEqual(modelProvenance, { kind: "model", data: null })
  assert.deepEqual(processProvenance, { kind: "process", data: null })
  assert.deepEqual(adapterProvenance({ via: "http" }), { kind: "adapter", data: { via: "http" } })
  assert.deepEqual([MACHINE_KIND, MODEL_KIND, PROCESS_KIND, ADAPTER_KIND], ["machine", "model", "process", "adapter"])
})

test("BLOCK.md is the frozen base — its digest is pinned, so changing the canon is a refounding, not an edit", () => {
  const canon = readFileSync(new URL("../../BLOCK.md", import.meta.url), "utf8")
  const digest = createHash("sha256").update(canon, "utf8").digest("hex")
  assert.equal(`sha256:${digest}`, "sha256:aa4b8b9657f9f8596eb75f26b98f5f68e16c6c8da1a49baed6f09ae49533a180")
})

test("BLOCK.md tells the truth — its normative vectors mint through the live codec", () => {
  const canon = readFileSync(new URL("../../BLOCK.md", import.meta.url), "utf8")
  const stated: readonly string[] = canon.match(/sha256:[0-9a-f]{64}/g) ?? []
  const block = CODEC.blockId({
    type: "message",
    payload: { role: "user", parts: [] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const blob = CODEC.blobId(new TextEncoder().encode("hello"))
  assert.ok(stated.includes(block as string)) // the canon's block vector is the codec's own minting
  assert.ok(stated.includes(blob as string)) // and so is its blob vector
})

test("§2.4 the Block type is nominal — a hand-written block-shaped literal never typechecks as a Block", () => {
  const genuine = someBlock("real")
  // @ts-expect-error a forged literal with an invented id is not a Block:
  // only create/verify mint instances, so the id is verified by construction
  const forged: Block = {
    id: genuine.id,
    type: genuine.type,
    payload: "forged",
    provenance,
    parents: [],
  }
  void forged
  assert.equal(Block.verify(asCandidate(genuine)).id, genuine.id)
})
