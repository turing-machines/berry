import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { blobIdFromText } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import type { ToolResult } from "../../core/message.ts"
import type { Llm, LlmConfig, LlmContext, LlmEvent } from "../../ports/llm.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { natureOf, projectParts, projectReference, renderResult } from "../../mmi/result-render.ts"
import { wireMessages } from "../../adapters/llm/openai-chat.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"

const machineProv = { kind: "machine", data: null }
const table = new Map<string, Block>()
const put = (block: Block): Block => {
  table.set(block.id, block)
  return block
}
const read = (id: BlockId) => table.get(id)
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  put(Block.create({ type: MESSAGE_TYPE, payload, provenance: machineProv, parents }))

const assistant = msg({ role: "assistant", parts: [{ kind: "text", text: "the answer" }] })
const blobBlock = put(
  Block.create({
    type: BLOB_TYPE,
    payload: { blob: blobIdFromText(`sha256:${"b".repeat(64)}`), mediaType: "image/png", size: 3 },
    provenance: machineProv,
    parents: [],
  }),
)
const processBlock = put(
  Block.create({
    type: PROCESS_TYPE,
    payload: {
      process: processIdFor(headNameFrom("main"), assistant.id),
      event: "stdout",
      part: { kind: "text", text: "beat" },
    },
    provenance: { kind: "process", data: null },
    parents: [assistant.id],
  }),
)

const okResult = (extension: JsonValue): ToolResult => {
  const decoded = decodeMessage({ role: "tool_result", call: assistant.id, status: "ok", ...(extension as object) })
  assert.ok(decoded.role === "tool_result")
  return decoded
}

test("§15.9/§17.6 a result part names a block: the ack carries its nature and the pinned target's projection", () => {
  const rendered = renderResult(read, okResult({ parts: [{ kind: "block", block: assistant.id }] }))
  assert.ok(isJsonObject(rendered))
  const parts = rendered["parts"]
  assert.ok(Array.isArray(parts) && isJsonObject(parts[0]))
  assert.deepEqual(parts[0]["nature"], { type: "message", role: "assistant" })
  assert.deepEqual(parts[0]["parts"], [{ kind: "text", text: "the answer" }]) // the historical projection, not a copy in the record
})

test("§10.3 a blob reference stays a compact descriptor — media type and size, never bytes", () => {
  const projected = projectReference(read, blobBlock.id)
  assert.deepEqual(projected, {
    block: blobBlock.id,
    nature: { type: "blob", mediaType: "image/png", size: 3 },
  })
})

test("§15.9 ref, binding and enqueued acks gain the pinned target's nature — never a later Ref's", () => {
  const ref = renderResult(read, okResult({ ref: { name: "answer", block: assistant.id } }))
  assert.ok(isJsonObject(ref) && isJsonObject(ref["ref"]))
  assert.deepEqual(ref["ref"]["nature"], { type: "message", role: "assistant" })

  const binding = renderResult(read, okResult({ binding: { key: "prefix/entry", at: { block: assistant.id } } }))
  assert.ok(isJsonObject(binding) && isJsonObject(binding["binding"]))
  assert.deepEqual(binding["binding"]["nature"], { type: "message", role: "assistant" })

  const enqueued = renderResult(read, okResult({ enqueued: { head: "worker", block: assistant.id } }))
  assert.ok(isJsonObject(enqueued) && isJsonObject(enqueued["enqueued"]))
  assert.deepEqual(enqueued["enqueued"]["nature"], { type: "message", role: "assistant" })
})

test("§10.2 a landing projects its process record whole — event and decoded unit beside the pin", () => {
  const projected = projectParts(read, [{ kind: "block", block: processBlock.id }])
  assert.equal(projected.length, 1)
  const part = projected[0]
  assert.ok(part !== undefined && part.kind === "json" && isJsonObject(part.value))
  assert.deepEqual(part.value["nature"], { type: "process", event: "stdout" })
  assert.deepEqual(part.value["part"], { kind: "text", text: "beat" })
})

test("§10.2 nested references stay compact — one level of projection, never a recursive dump", () => {
  const wrapper = msg({ role: "user", parts: [{ kind: "block", block: assistant.id }] }, [assistant.id])
  const projected = projectReference(read, wrapper.id)
  assert.ok(isJsonObject(projected) && Array.isArray(projected["parts"]))
  const inner = projected["parts"][0]
  assert.ok(isJsonObject(inner))
  assert.equal(inner["kind"], "block")
  assert.deepEqual(inner["nature"], { type: "message", role: "assistant" })
  assert.equal(inner["parts"], undefined) // nested content requires its own read (§10.3)
})

test("§15.9 non-success diagnostics parts project the same way — evidence reads without another call", () => {
  const failed = decodeMessage({
    role: "tool_result",
    call: assistant.id,
    status: "fault",
    fault: { code: "process_exit", detail: { code: 3 } },
    parts: [{ kind: "block", block: processBlock.id }],
  })
  assert.ok(failed.role === "tool_result")
  const rendered = renderResult(read, failed)
  assert.ok(isJsonObject(rendered) && Array.isArray(rendered["parts"]))
  const part = rendered["parts"][0]
  assert.ok(isJsonObject(part))
  assert.deepEqual(part["nature"], { type: "process", event: "stdout" })
})

test("§10.2 a block the reader cannot see projects as its id alone — never a guess", () => {
  const unknown = `sha256:${"e".repeat(64)}` as BlockId
  assert.deepEqual(projectReference(read, unknown), { block: unknown })
  assert.equal(natureOf(read, unknown), undefined)
})

test("§15.9 the adapter serializes the derived projection — the wire result is the enriched value", () => {
  const result = okResult({ parts: [{ kind: "block", block: assistant.id }] })
  const context: LlmContext = {
    system: [{ kind: "text", text: "identity" }],
    window: [{ id: assistant.id, message: result, rendered: renderResult(read, result) }],
    brief: "brief",
    tools: [],
    carry: null,
  }
  const wire = wireMessages(context)
  const tool = wire.find((m) => m.role === "tool")
  assert.ok(tool !== undefined)
  assert.ok(tool.content.includes('"nature"') && tool.content.includes("the answer"))
})

test("§10.2 the Step derives projections at context build — a landed block reaches the provider whole", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "identity" }] }, provenance: machineProv, parents: [] })
  const inner = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "the landed question" }] },
    provenance: machineProv,
    parents: [],
  })
  await records.commit({ blocks: [root, inner], applyRefs: [], headChanges: [Head.create(headNameFrom("main"), root.id, [inner.id])] })

  let seen: LlmContext | undefined
  const llm: Llm = {
    generate(_config: LlmConfig, context: LlmContext): AsyncIterable<LlmEvent> {
      seen = context
      return (async function* () {
        yield { kind: "text", delta: "read it" } as LlmEvent
        yield { kind: "end", carry: null } as LlmEvent
      })()
    },
  }
  const step = new Step({
    records,
    blobs,
    llm,
    config: { model: { provider: "fake", model: "fake-1" } } ,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
  })
  await step.run(headNameFrom("main"))
  assert.ok(seen !== undefined)
  const landing = seen.window.at(-1)
  assert.ok(landing !== undefined && "projected" in landing)
  const part = landing.projected[0]
  assert.ok(part !== undefined && part.kind === "json" && isJsonObject(part.value))
  assert.deepEqual(part.value["nature"], { type: "message", role: "user" })
  const wireText = JSON.stringify(wireMessages(seen))
  assert.ok(wireText.includes("the landed question")) // the model reads the input, not a bare id
})

test("§15.9 the launch ack states the delivery contract — the success is the launch alone", () => {
  const launched = renderResult(read, okResult({ process: "p1:main:sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }))
  assert.ok(isJsonObject(launched))
  assert.ok(String(launched["delivery"]).includes("queued input in later passes")) // the invisible state says itself
  const written = renderResult(read, okResult({ written: 35 }))
  assert.ok(isJsonObject(written) && written["delivery"] === undefined) // only the launch carries it
})
