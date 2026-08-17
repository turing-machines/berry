import { test } from "node:test"
import assert from "node:assert/strict"
import { isFault } from "../../core/fault.ts"
import type { BlobId } from "../../core/codec.ts"
import type { BlobStore } from "../../ports/blob-store.ts"

export type BlobRig = Readonly<{
  blobs: BlobStore
  /** §5.3: corrupt the stored bytes BEHIND one id, however this
   * adapter stores them — the suite then witnesses that a read
   * re-decides identity. Every adapter supplies it: a successor not
   * held to the read-side law would serve silent corruption. */
  tamper: (id: BlobId) => Promise<void>
  close: () => Promise<void>
}>

export type BlobFactory = () => Promise<BlobRig>

export const runBlobStoreSuite = (adapter: string, factory: BlobFactory): void => {
  const withRig = async (run: (rig: BlobRig) => Promise<void>): Promise<void> => {
    const rig = await factory()
    try {
      await run(rig)
    } finally {
      await rig.close()
    }
  }

  test(`${adapter}: blobs round-trip by content address and re-put is idempotent`, () =>
    withRig(async ({ blobs }) => {
      const bytes = new TextEncoder().encode("some bytes")
      const id = await blobs.put(bytes)
      assert.equal(await blobs.put(bytes), id)
      assert.deepEqual(await blobs.get(id), bytes)
      assert.equal(await blobs.get(("sha256:" + "0".repeat(64)) as never), undefined)
    }))

  test(`${adapter}: §2.6 no stored blob observes later mutation`, () =>
    withRig(async ({ blobs }) => {
      const bytes = new TextEncoder().encode("owned")
      const id = await blobs.put(bytes)
      bytes[0] = 0 // mutate the caller's buffer after put
      const first = await blobs.get(id)
      assert.equal(new TextDecoder().decode(first), "owned")
      first![0] = 0 // mutate a returned copy
      assert.equal(new TextDecoder().decode(await blobs.get(id)), "owned")
    }))

  test(`${adapter}: §5.3 a read RE-DECIDES identity — bytes that no longer hash to the requested id are a storage fault, distinct from missing`, () =>
    withRig(async ({ blobs, tamper }) => {
      const id = await blobs.put(new TextEncoder().encode("the truth"))
      await tamper(id)
      await assert.rejects(
        blobs.get(id),
        (e: unknown) => isFault(e) && e.fault.code === "storage_corrupt",
        "corruption is convicted at the read, never served as content or read as absence",
      )
    }))
}
