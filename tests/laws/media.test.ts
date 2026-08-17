import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { makeTextPool, materializeTrailing, mediaReader } from "../../machine/media.ts"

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

test("§10.5 materialized text pays the window budget: an over-pool page stays the compact descriptor, the notice teaches the paging road", async () => {
  // the live line: a child fetched a 4.5 MB page; the bytes rode into
  // the request through the media BYTE gate while the §9.5 wall
  // measured the result's 300-char envelope, and the pass burned at
  // the provider's own wall (model_rejected 400, ~1.35M tokens)
  const blobs = new MemoryBlobs()
  const page = "the fetched page body ".repeat(200_000) // ~4.4 MB of text
  const note = "a small fresh result that still fits"
  const pageBlob = await blobs.put(utf8.encode(page))
  const noteBlob = await blobs.put(utf8.encode(note))
  const pageDescriptor = put(
    Block.create({ type: BLOB_TYPE, payload: { blob: pageBlob, mediaType: "text/plain", size: page.length }, provenance: { kind: "process", data: null }, parents: [] }),
  )
  const noteDescriptor = put(
    Block.create({ type: BLOB_TYPE, payload: { blob: noteBlob, mediaType: "text/plain", size: note.length }, provenance: { kind: "process", data: null }, parents: [] }),
  )
  const call = msg({ role: "tool_call", tool: "web_fetch", input: {}, targets: {} })
  const result = msg(
    { role: "tool_result", call: call.id, status: "ok", parts: [{ kind: "block", block: pageDescriptor.id }, { kind: "block", block: noteDescriptor.id }] },
    [call.id, pageDescriptor.id, noteDescriptor.id],
  )
  const textPool = makeTextPool(10_000)
  const reader = mediaReader({ modalities: undefined, budgetBytes: 20 * 1024 * 1024, textPool, blobBytes: (id) => blobs.get(id) })
  const units = await materializeTrailing(read, [result], reader.materializeUnit)
  // the page never enters the request; the smaller unit still does
  assert.equal(units.blobText.get(pageBlob), undefined)
  assert.equal(units.blobText.get(noteBlob), note)
  assert.equal(textPool.remaining(), 10_000 - note.length) // the pool depletes by what was granted
  assert.equal(textPool.granted(), note.length) // and the gauge reads the ONE ledger
  const notice = reader.notices().find((f) => f.code === "text_over_window")
  assert.ok(notice !== undefined)
  const detail = notice.detail as { block: string; chars: number; hint: string }
  assert.equal(detail.block, pageDescriptor.id) // the notice names the address the model can page
  assert.equal(detail.chars, page.length)
  assert.ok(detail.hint.includes("read_file")) // the workspace paging road, taught at the point of use
})

test("§10.5 unaccepted media stays compact WITH a stated notice — the pass's senses and the transform road, at the point of use", async () => {
  // the live line: two pdf descriptors landed for an image-only model;
  // a projected descriptor looks the same whether or not media rode
  // beside it, so nothing stated the skip — the model text-mined
  // garbled watermark prose off the workspace while pages-as-images stood
  // one program away
  const blobs = new MemoryBlobs()
  const binary = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xc3, 0x28, 0xff]) // %PDF then bytes that hold no text
  const blob = await blobs.put(binary)
  const descriptor = put(
    Block.create({ type: BLOB_TYPE, payload: { blob, mediaType: "application/pdf", size: binary.length }, provenance: { kind: "user", data: null }, parents: [] }),
  )
  const reader = mediaReader({ modalities: ["image/*"], budgetBytes: 20 * 1024 * 1024, blobBytes: (id) => blobs.get(id) })
  assert.equal(await reader.materializeUnit(descriptor), undefined) // the descriptor stays compact
  const notice = reader.notices().find((f) => f.code === "media_unaccepted")
  assert.ok(notice !== undefined)
  const detail = notice.detail as { block: string; mediaType: string; modalities: readonly string[]; hint: string }
  assert.equal(detail.block, descriptor.id)
  assert.equal(detail.mediaType, "application/pdf")
  assert.deepEqual(detail.modalities, ["image/*"]) // the pass's own senses, stated
  assert.ok(detail.hint.includes("transform")) // the road taught where the skip happened

  // the gate, not a blanket: bytes the modalities DO accept ride as
  // media with no notice
  const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
  const imageBlob = await blobs.put(image)
  const imageDescriptor = put(
    Block.create({ type: BLOB_TYPE, payload: { blob: imageBlob, mediaType: "image/png", size: image.length }, provenance: { kind: "user", data: null }, parents: [] }),
  )
  const unit = await reader.materializeUnit(imageDescriptor)
  assert.ok(unit !== undefined && "media" in unit)
  assert.equal(reader.notices().filter((f) => f.code === "media_unaccepted").length, 1)
})

test("§10.5 the pool is one across lanes: what an earlier unit drew, a later unit cannot draw again", async () => {
  const blobs = new MemoryBlobs()
  const first = "x".repeat(6_000)
  const second = "y".repeat(6_000)
  const mk = async (text: string) => {
    const blob = await blobs.put(utf8.encode(text))
    return {
      blob,
      descriptor: put(
        Block.create({ type: BLOB_TYPE, payload: { blob, mediaType: "text/plain", size: text.length }, provenance: { kind: "process", data: null }, parents: [] }),
      ),
    }
  }
  const a = await mk(first)
  const b = await mk(second)
  const call = msg({ role: "tool_call", tool: "probe", input: {}, targets: {} })
  const result = msg(
    { role: "tool_result", call: call.id, status: "ok", parts: [{ kind: "block", block: a.descriptor.id }, { kind: "block", block: b.descriptor.id }] },
    [call.id, a.descriptor.id, b.descriptor.id],
  )
  const textPool = makeTextPool(10_000)
  const reader = mediaReader({ modalities: undefined, budgetBytes: 20 * 1024 * 1024, textPool, blobBytes: (id) => blobs.get(id) })
  const units = await materializeTrailing(read, [result], reader.materializeUnit)
  assert.equal(units.blobText.get(a.blob), first) // first fits
  assert.equal(units.blobText.get(b.blob), undefined) // the pool is spent
  assert.equal(reader.notices().filter((f) => f.code === "text_over_window").length, 1)
})

test("§10.5 standing text draws the pool first, and an over-window prompt entry is SKIPPED with a notice — never a composition fault", async () => {
  const { projectContext } = await import("../../mmi/context.ts")
  const { storeKeyFrom } = await import("../../core/names.ts")
  const blobs = new MemoryBlobs()
  const huge = "standing megabytes ".repeat(300_000) // ~5.7 MB declared in the prompt
  const small = "a short standing rule that fits"
  const mk = async (text: string) => {
    const blob = await blobs.put(utf8.encode(text))
    return put(
      Block.create({ type: BLOB_TYPE, payload: { blob, mediaType: "text/plain", size: text.length }, provenance: { kind: "machine", data: null }, parents: [] }),
    )
  }
  const hugeDescriptor = await mk(huge)
  const smallDescriptor = await mk(small)
  const declaration = put(
    Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "system", parts: [{ kind: "block", block: hugeDescriptor.id }, { kind: "block", block: smallDescriptor.id }] },
      provenance: { kind: "machine", data: null },
      parents: [hugeDescriptor.id, smallDescriptor.id],
    }),
  )
  const resultId = msg({ role: "assistant", parts: [{ kind: "text", text: "anchor" }] }).id
  const view = new Map([[storeKeyFrom("context"), { key: storeKeyFrom("context"), block: declaration.id, result: resultId }]])
  const textPool = makeTextPool(10_000)
  // ONE walk prices and projects: the over-window entry is SKIPPED with
  // its stated notice — the head keeps its passes to repair its own
  // store — and the smaller entry still stands
  const projected = await projectContext(view, { block: read, blobBytes: (id) => blobs.get(id), pool: textPool })
  const notice = projected.notices.find((f) => f.code === "context_over_window")
  assert.ok(notice !== undefined)
  const detail = notice.detail as { key: string; at: number; hint: string }
  assert.equal(detail.key, "context")
  assert.equal(detail.at, 0)
  assert.ok(detail.hint.includes("distilled"))
  const texts = projected.entries.map((p) => (p.kind === "text" ? p.text : "")).join("\n")
  assert.ok(texts.includes(small))
  assert.ok(!texts.includes("standing megabytes"))
})
