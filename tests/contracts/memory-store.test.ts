import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { runRecordStoreSuite } from "./record-store-suite.ts"
import { runBlobStoreSuite } from "./blob-store-suite.ts"

runRecordStoreSuite("memory", async () => {
  const blobs = new MemoryBlobs()
  return {
    records: new MemoryRecords(blobs),
    blobs,
    close: async () => undefined,
  }
})

runBlobStoreSuite("memory", async () => {
  const blobs = new MemoryBlobs()
  return {
    blobs,
    tamper: async (id) => blobs.corrupt(id),
    close: async () => undefined,
  }
})
