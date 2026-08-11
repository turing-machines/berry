import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { materializeTrailing, mediaReader } from "../../machine/media.ts"

const utf8 = new TextEncoder()
const provenance = { kind: "machine", data: null }
const table = new Map<string, Block>()
const put = (block: Block): Block => {
  table.set(block.id, block)
  return block
}
const read = (id: BlockId) => table.get(id)
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  put(Block.create({ type: MESSAGE_TYPE, payload, provenance, parents }))

test("§10.3 a trailing result's own blob part materializes — the pass answering a tool's oversized output reads it whole", async () => {
  // the live line: the §11.7 inline ceiling sent three fresh 8.7 KB
  // search results to the blob store, the reading pass saw only compact
  // descriptors, and the report silently built on two of five searches
  const blobs = new MemoryBlobs()
  const text = "the fresh output's own text"
  const blob = await blobs.put(utf8.encode(text))
  const descriptor = put(
    Block.create({ type: BLOB_TYPE, payload: { blob, mediaType: "text/plain", size: text.length }, provenance: { kind: "process", data: null }, parents: [] }),
  )
  const call = msg({ role: "tool_call", tool: "probe", input: {}, targets: { implementation: descriptor.id } }, [descriptor.id])
  const ok = msg({ role: "tool_result", call: call.id, status: "ok", parts: [{ kind: "block", block: descriptor.id }] }, [call.id, descriptor.id])
  const fault = msg(
    { role: "tool_result", call: call.id, status: "fault", fault: { code: "process_exit" }, parts: [{ kind: "block", block: descriptor.id }] },
    [call.id, descriptor.id],
  )
  const reader = mediaReader({ modalities: undefined, budgetBytes: 1024 * 1024, blobBytes: (id) => blobs.get(id) })

  const live = await materializeTrailing(read, [ok], reader.materializeUnit)
  assert.equal(live.blobText.get(blob), text) // the continued pass reads its own fresh output

  const diagnostics = await materializeTrailing(read, [fault], reader.materializeUnit)
  assert.equal(diagnostics.blobText.get(blob), text) // a fault's evidence opens the same way

  const historic = await materializeTrailing(read, [], reader.materializeUnit)
  assert.equal(historic.blobText.get(blob), undefined) // outside the trailing exchange nothing loads
})
