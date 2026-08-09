import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isFault } from "../../core/fault.ts"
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
