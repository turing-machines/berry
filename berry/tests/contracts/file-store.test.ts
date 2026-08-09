import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
