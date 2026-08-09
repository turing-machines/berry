import { test } from "node:test"
import assert from "node:assert/strict"
import type { BlobStore } from "../../ports/blob-store.ts"

export type BlobFactory = () => Promise<Readonly<{ blobs: BlobStore; close: () => Promise<void> }>>

export const runBlobStoreSuite = (adapter: string, factory: BlobFactory): void => {
  const withRig = async (run: (blobs: BlobStore) => Promise<void>): Promise<void> => {
    const rig = await factory()
    try {
      await run(rig.blobs)
    } finally {
      await rig.close()
    }
  }

  test(`${adapter}: blobs round-trip by content address and re-put is idempotent`, () =>
    withRig(async (blobs) => {
      const bytes = new TextEncoder().encode("some bytes")
      const id = await blobs.put(bytes)
      assert.equal(await blobs.put(bytes), id)
      assert.deepEqual(await blobs.get(id), bytes)
      assert.equal(await blobs.get(("sha256:" + "0".repeat(64)) as never), undefined)
    }))

  test(`${adapter}: §2.6 no stored blob observes later mutation`, () =>
    withRig(async (blobs) => {
      const bytes = new TextEncoder().encode("owned")
      const id = await blobs.put(bytes)
      bytes[0] = 0 // mutate the caller's buffer after put
      const first = await blobs.get(id)
      assert.equal(new TextDecoder().decode(first), "owned")
      first![0] = 0 // mutate a returned copy
      assert.equal(new TextDecoder().decode(await blobs.get(id)), "owned")
    }))
}
