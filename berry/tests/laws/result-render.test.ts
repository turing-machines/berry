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
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { natureOf, projectParts, projectReference, renderResult } from "../../mmi/result-render.ts"
import { wireMessages } from "../../adapters/model/openai-wire.ts"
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
  assert.deepEqual(parts[0]["nature"], { type: "message", role: "assistant", text: "the answer" })
  assert.deepEqual(parts[0]["parts"], [{ kind: "text", text: "the answer" }]) // the historical projection, not a copy in the record
})

test("§10.3 a blob reference stays a compact descriptor — media type and size, never bytes", () => {
  const projected = projectReference(read, blobBlock.id)
  assert.deepEqual(projected, {
    block: blobBlock.id,
    nature: { type: "blob", mediaType: "image/png", size: 3 },
  })
})

test("§3.7 the name the bytes wore at their door rides as descriptor provenance — the nature surfaces it, never resolves it", () => {
  const named = put(
    Block.create({
      type: BLOB_TYPE,
      payload: { blob: blobIdFromText(`sha256:${"c".repeat(64)}`), mediaType: "image/png", size: 3 },
      provenance: { kind: "adapter", data: { via: "http", name: "shot.png" } },
      parents: [],
    }),
  )
  assert.deepEqual(natureOf(read, named.id), { type: "blob", mediaType: "image/png", size: 3, name: "shot.png" })
})

test("§15.9 the nature's leading text tells a program from a narration — the live tape's exact miswire", () => {
  // a live machine emitted "wiring it up now" prose and wired the
  // narration as its tool's implementation; role alone blessed it —
  // the leading text convicts it
  const narration = msg({ role: "assistant", parts: [{ kind: "text", text: "Works. Wiring it up as a tool now." }] })
  const prose = renderResult(read, okResult({ store: { key: "notes/wiring", block: narration.id } }))
  assert.ok(isJsonObject(prose) && isJsonObject(prose["store"]) && isJsonObject(prose["store"]["nature"]))
  assert.equal(prose["store"]["nature"]["text"], "Works. Wiring it up as a tool now.")

  // the lawful flow pins the same role — its text says #! and confirms
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: `#!/usr/bin/env python3\n${"x".repeat(80)}` }] })
  const lawful = renderResult(read, okResult({ store: { key: "notes/tool", block: program.id } }))
  assert.ok(isJsonObject(lawful) && isJsonObject(lawful["store"]) && isJsonObject(lawful["store"]["nature"]))
  const nature = lawful["store"]["nature"] as { text: string; chars: number }
  assert.ok(nature.text.startsWith("#!/usr/bin/env python3"))
  assert.equal(nature.text.length, 64) // clipped, with the full length stated
  assert.equal(nature.chars, 103)
})

test("§15.9 the nature states the program reader's verdict — prose around one #! fence no longer convicts a working implementation", () => {
  // a live machine narrated, fenced a #! script below the prose, and read
  // its own leading prose in ack after ack as "the wrong block" — eight
  // passes hunting a success it already held; `program` IS the verdict of
  // the one reader dispatch runs
  const wired = msg({
    role: "assistant",
    parts: [{ kind: "text", text: "Doing it now — the script only, then store.\n\n```\n#!/usr/bin/env python3\nprint(1)\n```" }],
  })
  const rendered = renderResult(read, okResult({ store: { key: "notes/web_search", block: wired.id } }))
  assert.ok(isJsonObject(rendered) && isJsonObject(rendered["store"]) && isJsonObject(rendered["store"]["nature"]))
  const nature = rendered["store"]["nature"]
  assert.ok((nature["text"] as string).startsWith("Doing it now"))
  assert.equal(nature["program"], "#!/usr/bin/env python3")

  // pure narration earns no verdict — its absence is the conviction
  const narration = msg({ role: "assistant", parts: [{ kind: "text", text: "Wiring it up now." }] })
  const prose = renderResult(read, okResult({ store: { key: "notes/web_search", block: narration.id } }))
  assert.ok(isJsonObject(prose) && isJsonObject(prose["store"]) && isJsonObject(prose["store"]["nature"]))
  assert.equal("program" in (prose["store"]["nature"] as object), false)
})

test("§15.9 store and enqueued acks gain the pinned target's nature", () => {
  const stored = renderResult(read, okResult({ store: { key: "prefix/entry", block: assistant.id } }))
  assert.ok(isJsonObject(stored) && isJsonObject(stored["store"]))
  assert.deepEqual(stored["store"]["nature"], { type: "message", role: "assistant", text: "the answer" })

  const enqueued = renderResult(read, okResult({ enqueued: { head: "worker", block: assistant.id } }))
  assert.ok(isJsonObject(enqueued) && isJsonObject(enqueued["enqueued"]))
  assert.deepEqual(enqueued["enqueued"]["nature"], { type: "message", role: "assistant", text: "the answer" })
})

test("§10.2 a delivery projects its process record whole — event and decoded unit beside the pin", () => {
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
  assert.deepEqual(inner["nature"], { type: "message", role: "assistant", text: "the answer" })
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
  const context: ModelContext = {
    system: [{ kind: "text", text: "identity" }],
    window: [{ id: assistant.id, message: result, rendered: renderResult(read, result) }],
    brief: "brief",
    tools: [],
    carry: null,
  }
  const wire = wireMessages(context)
  const tool = wire.find((m) => m.role === "tool")
  assert.ok(tool !== undefined)
  assert.ok(typeof tool.content === "string") // a result without media stays one string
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
  await records.commit({ blocks: [root, inner], headChanges: [Head.create(headNameFrom("main"), root.id, [inner.id])] })

  let seen: ModelContext | undefined
  const model: Model = {
    generate(_config: ModelConfig, context: ModelContext): AsyncIterable<ModelEvent> {
      seen = context
      return (async function* () {
        yield { kind: "text", delta: "read it" } as ModelEvent
        yield { kind: "end", carry: null, usage: null } as ModelEvent
      })()
    },
  }
  const step = new Step({
    records,
    blobs,
    model,
    config: { model: { provider: "fake", model: "fake-1" } } ,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
  })
  await step.run(headNameFrom("main"))
  assert.ok(seen !== undefined)
  const delivery = seen.window.at(-1)
  assert.ok(delivery !== undefined && "projected" in delivery)
  const part = delivery.projected[0]
  assert.ok(part !== undefined && part.kind === "json" && isJsonObject(part.value))
  assert.deepEqual(part.value["nature"], { type: "message", role: "user", text: "the landed question" })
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

test("§15.9 a live tool store's ack states the projection fact and the wired body; the reserved namespace never earns it", () => {
  const descriptorBlock = msg({ role: "assistant", parts: [{ kind: "json", value: { description: "d", body: assistant.id as string } }] })
  const bound = renderResult(read, okResult({ store: { key: "tools/serper_search", block: descriptorBlock.id } }))
  assert.ok(isJsonObject(bound) && isJsonObject(bound["store"]))
  assert.ok(String(bound["store"]["projects"]).includes("callable tool serper_search")) // bound means callable, said at the moment of naming
  const body = bound["store"]["body"]
  assert.ok(isJsonObject(body) && body["block"] === assistant.id, "the ack names the wired implementation")
  const dialBlock = msg({ role: "assistant", parts: [{ kind: "json", value: false }] })
  const dial = renderResult(read, okResult({ store: { key: "tools/sys_load", block: dialBlock.id } }))
  assert.ok(isJsonObject(dial) && isJsonObject(dial["store"]) && dial["store"]["projects"] === undefined)
  const configBlock = msg({ role: "assistant", parts: [{ kind: "json", value: { model: "x" } }] })
  const config = renderResult(read, okResult({ store: { key: "model/config", block: configBlock.id } }))
  assert.ok(isJsonObject(config) && isJsonObject(config["store"]) && config["store"]["projects"] === undefined)
})

test("§13.1/§15.9 the store ack's delivery claim follows the body's own verdict — never an unconditional stdin", () => {
  const projectsOf = (body: BlockId): string => {
    const descriptor = msg({ role: "assistant", parts: [{ kind: "json", value: { description: "d", body: body as string } }] }, [body])
    const rendered = renderResult(read, okResult({ store: { key: "tools/probe", block: descriptor.id } }))
    assert.ok(isJsonObject(rendered) && isJsonObject(rendered["store"]))
    return String(rendered["store"]["projects"])
  }
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: "#!/usr/bin/env python3\nprint(1)" }] })
  assert.ok(projectsOf(program.id).includes("stdin")) // a program body keeps the stdin contract
  // the live drift: a prompt-bodied tool runs the Model callee (§13.1),
  // and the old unconditional stdin claim lied over it
  assert.ok(projectsOf(assistant.id).includes("callee's first message"))
  assert.ok(projectsOf(blobBlock.id).includes("bytes decide")) // unread bytes stay undecided here
})

test("§15.9 a stdin ack names what actually flowed: the pinned source's nature rides beside the count", () => {
  const call = msg({
    role: "tool_call",
    tool: "sys_stdin",
    input: { process: "p1:main:sha256:" + "a".repeat(64) },
    targets: { block: blobBlock.id },
  })
  const decoded = decodeMessage({ role: "tool_result", call: call.id, status: "ok", written: 3 })
  assert.ok(decoded.role === "tool_result")
  const rendered = renderResult(read, decoded)
  assert.ok(isJsonObject(rendered))
  const source = rendered["source"]
  assert.ok(isJsonObject(source) && source["block"] === blobBlock.id)
  assert.ok(isJsonObject(source["nature"]) && source["nature"]["mediaType"] === "image/png") // a program piped its own source would show here
})

test("§15.9 a quoted act discriminates in its nature — an imported closure's interior no longer answers bare role", () => {
  // the live tape: a machine imported the history closure of a foreign
  // tool call, and every call and result inside answered `role` alone —
  // the descriptor it needed sat unreadable in the very chain it held
  const call = msg({
    role: "tool_call",
    tool: "search",
    input: { q: "a question long enough to clip past the sixty-four character teaser" },
    targets: { implementation: blobBlock.id },
  })
  const callNature = natureOf(read, call.id)
  assert.ok(isJsonObject(callNature))
  assert.equal(callNature["tool"], "search")
  assert.equal(String(callNature["input"]).length, 64)
  assert.equal(callNature["chars"], JSON.stringify({ q: "a question long enough to clip past the sixty-four character teaser" }).length)

  const bound = msg(
    { role: "tool_result", call: call.id, status: "ok", store: { key: "tools/search", value: { description: "d" } } },
    [call.id],
  )
  assert.deepEqual(natureOf(read, bound.id), { type: "message", role: "tool_result", status: "ok", field: "store" })

  const failed = msg(
    { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_unknown", detail: {} } },
    [call.id],
  )
  assert.deepEqual(natureOf(read, failed.id), { type: "message", role: "tool_result", status: "fault", code: "tool_unknown" })
})

test("§10.3 the live read opens a quoted act whole; history collapses it back to nature", () => {
  const storeCall = msg({
    role: "tool_call",
    tool: "sys_store",
    input: { key: "tools/search", value: { description: "d" } },
    targets: { block: blobBlock.id },
  })
  const storeResult = msg(
    {
      role: "tool_result",
      call: storeCall.id,
      status: "ok",
      store: { key: "tools/search", value: { description: "d", input: { type: "object" } }, block: blobBlock.id },
    },
    [storeCall.id],
  )

  // the sys_load the next pass is continuing — the quote is the canonical
  // descriptor, readable for re-enactment on this trajectory
  const reading = okResult({ parts: [{ kind: "block", block: storeResult.id }] })
  const live = renderResult(read, reading, () => undefined)
  assert.ok(isJsonObject(live) && Array.isArray(live["parts"]) && isJsonObject(live["parts"][0]))
  const quote = live["parts"][0]["quote"]
  assert.ok(isJsonObject(quote) && isJsonObject(quote["store"]))
  assert.deepEqual(quote["store"]["value"], { description: "d", input: { type: "object" } })

  // a quoted call opens as tool, input and pinned targets
  const readingCall = okResult({ parts: [{ kind: "block", block: storeCall.id }] })
  const liveCall = renderResult(read, readingCall, () => undefined)
  assert.ok(isJsonObject(liveCall) && Array.isArray(liveCall["parts"]) && isJsonObject(liveCall["parts"][0]))
  const callQuote = liveCall["parts"][0]["quote"]
  assert.ok(isJsonObject(callQuote))
  assert.equal(callQuote["tool"], "sys_store")
  assert.deepEqual(callQuote["input"], { key: "tools/search", value: { description: "d" } })
  assert.ok(isJsonObject(callQuote["targets"]) && isJsonObject(callQuote["targets"]["block"]))
  assert.equal(callQuote["targets"]["block"]["block"], blobBlock.id)

  // history moved on: the same stored record projects nature-only again
  const historical = renderResult(read, reading)
  assert.ok(isJsonObject(historical) && Array.isArray(historical["parts"]) && isJsonObject(historical["parts"][0]))
  assert.equal(historical["parts"][0]["quote"], undefined)
  assert.ok(isJsonObject(historical["parts"][0]["nature"]))
})

test("§14.6/§17.6 a head ack derives the entry's nature from the call's own pin — the stored result carries no copy", () => {
  const entry = msg({ role: "assistant", parts: [{ kind: "text", text: "You are a worker head." }] })
  const runCall = msg({ role: "tool_call", tool: "sys_run", input: { name: "worker" }, targets: { block: entry.id } }, [entry.id])
  const runResult = msg({ role: "tool_result", call: runCall.id, status: "ok", head: "worker" }, [runCall.id])
  const decoded = decodeMessage(runResult.payload)
  assert.ok(decoded.role === "tool_result" && decoded.status === "ok")
  assert.equal(decoded.extension["entry"], undefined) // the record is the exact field
  const ack = renderResult(read, decoded)
  assert.ok(isJsonObject(ack))
  assert.equal(ack["head"], "worker")
  const entryRef = ack["entry"]
  assert.ok(isJsonObject(entryRef) && entryRef["block"] === entry.id)
  assert.ok(isJsonObject(entryRef["nature"]) && entryRef["nature"]["role"] === "assistant")
})
