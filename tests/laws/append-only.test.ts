import { test } from "node:test"
import assert from "node:assert/strict"
import type { RecordStore, RecordSnapshot } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"
import { Block, machineProvenance, MESSAGE_TYPE } from "../../core/block.ts"
import { headNameFrom } from "../../core/names.ts"
import { Head } from "../../machine/head.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"

/**
 * §1.1/§5.11: APPEND-ONLY — there is no delete. The law is enforced by
 * the ABSENCE of a gesture on the port surfaces, so its witness is the
 * exact enumeration of every member: a widened port (a delete(), a
 * truncate(), a mutable handle) reddens `npm run check` through tsc
 * before any adapter could implement it. Before these pins, adding
 * `delete(id)` to RecordStore passed the whole gate green.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never
const _recordSurface: Exact<keyof RecordStore, "line" | "snapshot" | "commit"> = true
const _blobSurface: Exact<keyof BlobStore, "put" | "get"> = true
// §1.1: reading is a pure fold — the snapshot surface holds only reads.
const _snapshotSurface: Exact<keyof RecordSnapshot, "block" | "blockIds" | "head" | "headsInNameOrder"> = true
void _recordSurface, _blobSurface, _snapshotSurface

const provenance = machineProvenance("test")
const message = (text: string, parents: readonly Block["id"][] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text }] }, provenance, parents })

test("§1.1 a committed block outlives every later commit — nothing supersedes by removal", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const main = headNameFrom("main")
  const first = message("first")
  await records.commit({ blocks: [first], headChanges: [Head.create(main, first.id, [])] })
  const before = await records.snapshot()
  for (let i = 0; i < 5; i += 1) {
    const at = await records.snapshot()
    const state = at.head(main)
    assert.ok(state !== undefined)
    const next = message(`later ${i}`, [state.tip])
    await records.commit({ blocks: [next], headChanges: [new Head(state).advance(next.id, 0)] })
  }
  const after = await records.snapshot()
  assert.deepEqual(after.block(first.id)?.payload, first.payload, "the first block still reads whole")
  // §5.4: an earlier snapshot is a commit boundary — later commits never
  // reach back into it.
  assert.equal([...before.blockIds()].length, 1)
  assert.equal([...after.blockIds()].length, 6)
})
