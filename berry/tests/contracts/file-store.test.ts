import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isFault } from "../../core/fault.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import { FileBlobs } from "../../adapters/storage/file-blobs.ts"
import { FileRecords } from "../../adapters/storage/file-records.ts"
import { runRecordStoreSuite } from "./record-store-suite.ts"
import { runBlobStoreSuite } from "./blob-store-suite.ts"

runRecordStoreSuite("file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-store-"))
  const blobs = await FileBlobs.open(join(dir, "blobs"))
  let records = await FileRecords.open(join(dir, "records"), blobs)
  return {
    records,
    blobs,
    reopen: async () => {
      await records.close()
      records = await FileRecords.open(join(dir, "records"), blobs)
      return records
    },
    close: async () => {
      await records.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
})

runBlobStoreSuite("file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-blobs-"))
  return {
    blobs: await FileBlobs.open(dir),
    close: async () => rm(dir, { recursive: true, force: true }),
  }
})

test("§5.3 bytes that no longer hash to the requested id are a storage fault, distinct from missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-blobs-"))
  try {
    const blobs = await FileBlobs.open(dir)
    const id = await blobs.put(new TextEncoder().encode("honest bytes"))
    const stored = await readdir(dir)
    assert.equal(stored.length, 1) // layout stays private; the one file is the one blob
    await writeFile(join(dir, stored[0]!), new TextEncoder().encode("altered bytes")) // same length, different content
    await assert.rejects(
      () => blobs.get(id),
      (e: unknown) => isFault(e) && e.fault.code === "storage_corrupt",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.10 one process owns a records directory: a live claim refuses, a dead or foreign claim is taken over", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-lock-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    // a second open of the live directory refuses before it can interleave the log
    await assert.rejects(
      () => FileRecords.open(join(dir, "records"), blobs),
      (e: unknown) => isFault(e) && e.fault.code === "storage_locked",
    )
    await records.close()
    // after a clean close the claim is gone
    const again = await FileRecords.open(join(dir, "records"), blobs)
    await again.close()
    // a crash's residue: a claim naming a dead process is taken over
    await writeFile(join(dir, "records", "lock"), JSON.stringify({ pid: 2 ** 30, dir: join(dir, "records") }))
    const after = await FileRecords.open(join(dir, "records"), blobs)
    await after.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("§5.1 a failed log write poisons the instance: no optimistic retry can double-append under one fence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-poison-"))
  try {
    const blobs = await FileBlobs.open(join(dir, "blobs"))
    const records = await FileRecords.open(join(dir, "records"), blobs)
    const block = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "first" }] },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    await records.commit({ blocks: [block], applyRefs: [], headChanges: [] })
    // sever the handle beneath the store: the next write fails mid-flight
    await records.close()
    const second = Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "text", text: "second" }] },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    await assert.rejects(
      () => records.commit({ blocks: [second], applyRefs: [], headChanges: [] }),
      (e: unknown) => isFault(e) && e.fault.code === "storage_failed",
    )
    // poisoned: every later commit answers the same fault instead of appending
    await assert.rejects(
      () => records.commit({ blocks: [second], applyRefs: [], headChanges: [] }),
      (e: unknown) => isFault(e) && e.fault.code === "storage_failed",
    )
    // the reopen replay is the truth: the first commit stands, nothing doubled
    const reopened = await FileRecords.open(join(dir, "records"), blobs)
    const at = await reopened.snapshot()
    assert.ok(at.block(block.id) !== undefined)
    assert.equal(at.block(second.id), undefined)
    await reopened.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
