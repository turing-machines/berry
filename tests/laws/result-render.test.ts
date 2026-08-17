import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE, PROCESS_TYPE, sendProvenance } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { blobIdFromText } from "../../core/codec.ts"
import { headNameFrom, processIdFor } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import type { ToolResult } from "../../core/message.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { exposedMediaDescriptors, previewOf, projectParts, projectReference, renderResult } from "../../mmi/result-render.ts"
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

test("§15.9/§17.6 a result part names a block: the ack carries its preview and the pinned target's projection", () => {
  const rendered = renderResult(read, okResult({ parts: [{ kind: "block", block: assistant.id }] }))
  assert.ok(isJsonObject(rendered))
  const parts = rendered["parts"]
  assert.ok(Array.isArray(parts) && isJsonObject(parts[0]))
  assert.deepEqual(parts[0]["preview"], { type: "message", role: "assistant", text: "the answer" })
  assert.deepEqual(parts[0]["parts"], [{ kind: "text", text: "the answer" }]) // the historical projection, not a copy in the record
})

test("§10.9/§5.7 a process frame wears its launch call's face — a silent exit is never anonymous", () => {
  // The witness: a ticker's wordless exit landed while an installer
  // stood detached, and the model attributed the exit to the installer
  // — the bare frame never said WHOSE corpse it was. The face derives
  // from the launch call the frame's first parent pins.
  const launch = msg({ role: "tool_call", tool: "sys_spawn", input: { value: 'sleep 180 && echo "INSTALL_TICK"' }, targets: {} })
  const tick = put(
    Block.create({
      type: PROCESS_TYPE,
      payload: { process: processIdFor(headNameFrom("main"), launch.id), event: "exit", code: 0, signal: null },
      provenance: { kind: "process", data: null },
      parents: [launch.id],
    }),
  )
  const projected = projectReference(read, tick.id)
  assert.ok(isJsonObject(projected))
  assert.equal(projected["from"], 'sys_spawn sleep 180 && echo "INSTALL_TICK"')
  // a bash frame names its command the same way
  const bashCall = msg({ role: "tool_call", tool: "bash", input: { command: "npx playwright install chromium --with-deps" }, targets: {} })
  const out = put(
    Block.create({
      type: PROCESS_TYPE,
      payload: { process: processIdFor(headNameFrom("main"), bashCall.id), event: "stdout", part: { kind: "text", text: "x" } },
      provenance: { kind: "process", data: null },
      parents: [bashCall.id],
    }),
  )
  const p2 = projectReference(read, out.id)
  assert.ok(isJsonObject(p2))
  assert.equal(p2["from"], "bash npx playwright install chromium --with-deps")
})

test("§10.3 a blob reference stays a compact descriptor — media type, size and the TAUGHT ROAD to the bytes, never the bytes", () => {
  // §17 Priors: the graph pointer rides the descriptor itself — a live
  // model hunted the filesystem for an attachment's NAME through six
  // bash passes before recalling that the bytes live in the graph.
  const projected = projectReference(read, blobBlock.id)
  assert.deepEqual(projected, {
    block: blobBlock.id,
    preview: { type: "blob", mediaType: "image/png", size: 3, bytes: `graph:${blobBlock.id}` },
  })
})

test("§3.7 the name the bytes wore at their door rides as descriptor provenance — the preview surfaces it, never resolves it", () => {
  const named = put(
    Block.create({
      type: BLOB_TYPE,
      payload: { blob: blobIdFromText(`sha256:${"c".repeat(64)}`), mediaType: "image/png", size: 3 },
      provenance: { kind: "adapter", data: { via: "http", name: "shot.png" } },
      parents: [],
    }),
  )
  assert.deepEqual(previewOf(read, named.id), { type: "blob", mediaType: "image/png", size: 3, name: "shot.png", bytes: `graph:${named.id}` })
})

test("§15.9 the preview's leading text tells a program from a narration — the live tape's exact miswire", () => {
  // a live machine emitted "wiring it up now" prose and wired the
  // narration as its tool's implementation; role alone blessed it —
  // the leading text convicts it
  const narration = msg({ role: "assistant", parts: [{ kind: "text", text: "Works. Wiring it up as a tool now." }] })
  const prose = renderResult(read, okResult({ store: { key: "notes/wiring", block: narration.id } }))
  assert.ok(isJsonObject(prose) && isJsonObject(prose["store"]) && isJsonObject(prose["store"]["preview"]))
  assert.equal(prose["store"]["preview"]["text"], "Works. Wiring it up as a tool now.")

  // the lawful flow pins the same role — its text says #! and confirms
  const program = msg({ role: "assistant", parts: [{ kind: "text", text: `#!/usr/bin/env python3\n${"x".repeat(80)}` }] })
  const lawful = renderResult(read, okResult({ store: { key: "notes/tool", block: program.id } }))
  assert.ok(isJsonObject(lawful) && isJsonObject(lawful["store"]) && isJsonObject(lawful["store"]["preview"]))
  const preview = lawful["store"]["preview"] as { text: string; chars: number }
  assert.ok(preview.text.startsWith("#!/usr/bin/env python3"))
  assert.equal(preview.text.length, 64) // clipped, with the full length stated
  assert.equal(preview.chars, 103)
})

test("§15.9 the preview states the program reader's verdict — prose around one #! fence no longer convicts a working implementation", () => {
  // a live machine narrated, fenced a #! script below the prose, and read
  // its own leading prose in ack after ack as "the wrong block" — eight
  // passes hunting a success it already held; `program` IS the verdict of
  // the one reader dispatch runs
  const wired = msg({
    role: "assistant",
    parts: [{ kind: "text", text: "Doing it now — the script only, then store.\n\n```\n#!/usr/bin/env python3\nprint(1)\n```" }],
  })
  const rendered = renderResult(read, okResult({ store: { key: "notes/web_search", block: wired.id } }))
  assert.ok(isJsonObject(rendered) && isJsonObject(rendered["store"]) && isJsonObject(rendered["store"]["preview"]))
  const preview = rendered["store"]["preview"]
  assert.ok((preview["text"] as string).startsWith("Doing it now"))
  assert.equal(preview["program"], "#!/usr/bin/env python3")

  // pure narration earns no verdict — its absence is the conviction
  const narration = msg({ role: "assistant", parts: [{ kind: "text", text: "Wiring it up now." }] })
  const prose = renderResult(read, okResult({ store: { key: "notes/web_search", block: narration.id } }))
  assert.ok(isJsonObject(prose) && isJsonObject(prose["store"]) && isJsonObject(prose["store"]["preview"]))
  assert.equal("program" in (prose["store"]["preview"] as object), false)
})

test("§15.9 store and enqueued acks gain the pinned target's preview", () => {
  const stored = renderResult(read, okResult({ store: { key: "notes/entry", block: assistant.id } }))
  assert.ok(isJsonObject(stored) && isJsonObject(stored["store"]))
  assert.deepEqual(stored["store"]["preview"], { type: "message", role: "assistant", text: "the answer" })

  const enqueued = renderResult(read, okResult({ enqueued: { head: "worker", block: assistant.id } }))
  assert.ok(isJsonObject(enqueued) && isJsonObject(enqueued["enqueued"]))
  assert.deepEqual(enqueued["enqueued"]["preview"], { type: "message", role: "assistant", text: "the answer" })
})

test("§10.2 a delivery projects its process record whole — event and decoded unit beside the pin", () => {
  const projected = projectParts(read, [{ kind: "block", block: processBlock.id }])
  assert.equal(projected.length, 1)
  const part = projected[0]
  assert.ok(part !== undefined && part.kind === "json" && isJsonObject(part.value))
  assert.deepEqual(part.value["preview"], { type: "process", event: "stdout" })
  assert.deepEqual(part.value["part"], { kind: "text", text: "beat" })
})

test("§10.2 nested references stay compact — one level of projection, never a recursive dump", () => {
  const wrapper = msg({ role: "user", parts: [{ kind: "block", block: assistant.id }] }, [assistant.id])
  const projected = projectReference(read, wrapper.id)
  assert.ok(isJsonObject(projected) && Array.isArray(projected["parts"]))
  const inner = projected["parts"][0]
  assert.ok(isJsonObject(inner))
  assert.equal(inner["kind"], "block")
  assert.deepEqual(inner["preview"], { type: "message", role: "assistant", text: "the answer" })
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
  assert.deepEqual(part["preview"], { type: "process", event: "stdout" })
})

test("§10.2 a block the reader cannot see projects as its id alone — never a guess", () => {
  const unknown = `sha256:${"e".repeat(64)}` as BlockId
  assert.deepEqual(projectReference(read, unknown), { block: unknown })
  assert.equal(previewOf(read, unknown), undefined)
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
  assert.ok(tool.content.includes('"preview"') && tool.content.includes("the answer"))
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
  assert.deepEqual(part.value["preview"], { type: "message", role: "user", text: "the landed question" })
  const wireText = JSON.stringify(wireMessages(seen))
  assert.ok(wireText.includes("the landed question")) // the model reads the input, not a bare id
})

test("§15.9 the launch ack states the delivery contract — the success is the launch alone", () => {
  const launched = renderResult(read, okResult({ process: "proc:main:sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }))
  assert.ok(isJsonObject(launched))
  assert.ok(String(launched["delivery"]).includes("queued input in later passes")) // the invisible state says itself
  const written = renderResult(read, okResult({ written: 35 }))
  assert.ok(isJsonObject(written) && written["delivery"] === undefined) // only the launch carries it
})

test("§11.12/§15.9 a detached tool ack states its CAUSE and the request/reply hint — never a bare detached: true", () => {
  // The live tape: a proxy tool answered on stdout but its child held
  // the event loop, the call detached, and the model read the bare flag
  // as "the machine treats every program as a process" — the cause
  // (budget elapsed, program still running) and the hint (answer, then
  // exit) ride the ack now.
  const detached = renderResult(
    read,
    okResult({ parts: [], process: "proc:main:sha256:" + "a".repeat(64), detached: true }),
  )
  assert.ok(isJsonObject(detached))
  const delivery = String(detached["delivery"])
  assert.ok(delivery.includes("budget elapsed"), "the cause is stated")
  assert.ok(delivery.includes("EXITS"), "the request/reply hint is stated")
  // a live model read "records keep arriving" and still burned seven
  // passes sleep-polling — the waiting GESTURE is stated now
  assert.ok(delivery.includes("END THE PASS"), "the waiting gesture is taught")
  // and its limit: a silent counterpart wakes nobody — a live model
  // ended its pass over a poisoned pipe and slept until the user spoke
  assert.ok(delivery.includes("arm a ticker"), "the deadline gesture is taught beside the wait")
  const launched = renderResult(read, okResult({ process: "proc:main:sha256:" + "b".repeat(64) }))
  assert.ok(isJsonObject(launched) && !String(launched["delivery"]).includes("budget elapsed"), "a plain launch keeps the launch contract")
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

test("§15.9 a stdin ack names what actually flowed: the pinned source's preview rides beside the count", () => {
  const call = msg({
    role: "tool_call",
    tool: "sys_stdin",
    input: { process: "proc:main:sha256:" + "a".repeat(64) },
    targets: { block: blobBlock.id },
  })
  const decoded = decodeMessage({ role: "tool_result", call: call.id, status: "ok", written: 3 })
  assert.ok(decoded.role === "tool_result")
  const rendered = renderResult(read, decoded)
  assert.ok(isJsonObject(rendered))
  const source = rendered["source"]
  assert.ok(isJsonObject(source) && source["block"] === blobBlock.id)
  assert.ok(isJsonObject(source["preview"]) && source["preview"]["mediaType"] === "image/png") // a program piped its own source would show here
})

test("§15.6/§15.9 a stdin ack derives the framing fact: an unterminated tail and an empty write state themselves; a closed or newline-ended write stays quiet", () => {
  // The live tape: three newline-separated JSON-RPC documents, the last
  // unterminated — the counterpart's line reader never parsed it, and
  // the model waited passes on `written: 280`; its later empty "flush"
  // acked `written: 0` and entered nothing. The fact derives from the
  // call's own pin at projection, so that tape heals by reading alone.
  const renderedFor = (text: string, input: JsonValue, written: number): JsonValue => {
    const pinned = msg({ role: "assistant", parts: [{ kind: "text", text }] })
    const call = msg({ role: "tool_call", tool: "sys_stdin", input, targets: { block: pinned.id } })
    const decoded = decodeMessage({ role: "tool_result", call: call.id, status: "ok", written })
    assert.ok(decoded.role === "tool_result")
    return renderResult(read, decoded)
  }
  const pid = "proc:main:sha256:" + "a".repeat(64)
  const open = renderedFor('{"id":2,"method":"tools/list"}', { process: pid }, 29)
  assert.ok(isJsonObject(open) && String(open["framing"]).includes("do not end in a newline"), "the open line says itself")
  // a live model learned the framing from this fact, then wrote its
  // clean handshake ONTO the poisoned line — the continuation is stated
  assert.ok(String(open["framing"]).includes("EXTEND this same open line"), "later writes extend the open line — stated")
  const closedLine = renderedFor('{"id":2}\n', { process: pid }, 9)
  assert.ok(isJsonObject(closedLine) && closedLine["framing"] === undefined, "a completed line needs no fact")
  const declared = renderedFor('{"id":2}', { process: pid, line: true }, 9)
  assert.ok(isJsonObject(declared) && declared["framing"] === undefined, "line: true — the machine terminated the frame itself")
  // end: true is EOF — every frame completes, and the CLOSED pipe says
  // itself: a live model handshook three documents under end: true and
  // the counterpart exited before answering the third
  const eof = renderedFor('{"id":2}', { process: pid, end: true }, 8)
  assert.ok(isJsonObject(eof) && String(eof["framing"]).includes("CLOSED"), "the closed pipe is a stated fact")
  assert.ok(String(eof["framing"]).includes("keeps end off"), "the dialogue hint rides the fact")
  const empty = renderedFor("x", { process: pid }, 0)
  assert.ok(isJsonObject(empty) && String(empty["framing"]).includes("wrote 0 bytes"), "an empty write is never a silent ok")
  // a binary (blob-pinned) write stays quiet — the pipe is dumb and the fact is textual
  const call = msg({ role: "tool_call", tool: "sys_stdin", input: { process: pid }, targets: { block: blobBlock.id } })
  const decoded = decodeMessage({ role: "tool_result", call: call.id, status: "ok", written: 3 })
  assert.ok(decoded.role === "tool_result")
  const binary = renderResult(read, decoded)
  assert.ok(isJsonObject(binary) && binary["framing"] === undefined)
})

test("§15.9 a quoted act discriminates in its preview — an imported closure's interior no longer answers bare role", () => {
  // the live tape: a machine imported the history closure of a foreign
  // tool call, and every call and result inside answered `role` alone —
  // the descriptor it needed sat unreadable in the very chain it held
  const call = msg({
    role: "tool_call",
    tool: "search",
    input: { q: "a question long enough to clip past the sixty-four character teaser" },
    targets: { implementation: blobBlock.id },
  })
  const callPreview = previewOf(read, call.id)
  assert.ok(isJsonObject(callPreview))
  assert.equal(callPreview["tool"], "search")
  assert.equal(String(callPreview["input"]).length, 64)
  assert.equal(callPreview["chars"], JSON.stringify({ q: "a question long enough to clip past the sixty-four character teaser" }).length)

  const bound = msg(
    { role: "tool_result", call: call.id, status: "ok", store: { key: "tools/search", value: { description: "d" } } },
    [call.id],
  )
  assert.deepEqual(previewOf(read, bound.id), { type: "message", role: "tool_result", status: "ok", field: "store" })

  const failed = msg(
    { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_unknown", detail: {} } },
    [call.id],
  )
  assert.deepEqual(previewOf(read, failed.id), { type: "message", role: "tool_result", status: "fault", code: "tool_unknown" })
})

test("§10.3 the live read opens a quoted act whole; history collapses it back to preview", () => {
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

  // history moved on: the same stored record projects preview-only again
  const historical = renderResult(read, reading)
  assert.ok(isJsonObject(historical) && Array.isArray(historical["parts"]) && isJsonObject(historical["parts"][0]))
  assert.equal(historical["parts"][0]["quote"], undefined)
  assert.ok(isJsonObject(historical["parts"][0]["preview"]))
})

test("§14.6/§17.6 a head ack derives the entry's preview from the call's own pin — the stored result carries no copy", () => {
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
  assert.ok(isJsonObject(entryRef["preview"]) && entryRef["preview"]["role"] === "assistant")
})

test("§15.10 a standing name states its price when it is named — the context declaration and tool acks carry the recurring chars", () => {
  // the standing declaration: its whole projection rides every window until re-declared
  const rule = msg({ role: "assistant", parts: [{ kind: "text", text: "always answer in haiku" }] })
  const declaration = msg({ role: "system", parts: [{ kind: "block", block: rule.id }] }, [rule.id])
  const banded = renderResult(read, okResult({ store: { key: "context", block: declaration.id } }))
  assert.ok(isJsonObject(banded) && isJsonObject(banded["store"]))
  const bandStanding = String((banded["store"] as { standing?: string }).standing)
  assert.match(bandStanding, /~\d+ chars/)
  assert.ok(bandStanding.includes("every pass"))
  // a tool declaration: the descriptor rides every pass's tool table
  const body = msg({ role: "user", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] })
  const descriptor = msg({
    role: "assistant",
    parts: [{ kind: "json", value: { description: "say hi", input: { type: "object" }, body: body.id } }],
  }, [body.id])
  const declared = renderResult(read, okResult({ store: { key: "tools/hi", block: descriptor.id } }))
  assert.ok(isJsonObject(declared) && isJsonObject(declared["store"]))
  const toolStanding = String((declared["store"] as { standing?: string }).standing)
  assert.match(toolStanding, /~\d+ chars/)
  // a FREE key carries no standing price — it costs one listing line, not a body
  const free = renderResult(read, okResult({ store: { key: "notes/cheap", block: rule.id } }))
  assert.ok(isJsonObject(free) && isJsonObject(free["store"]))
  assert.equal((free["store"] as { standing?: string }).standing, undefined)
})

test("\u00a77.5 THE SENDER RIDES THE DELIVERY: a send envelope projects transparently \u2014 inner message at full depth, sender and reply road from provenance; media exposure spends no depth on the wrap", () => {
  const sent = msg({ role: "assistant", parts: [{ kind: "text", text: "Please open YouTube in a browser \u2014 the caller is waiting on the line and this text is far longer than any 64-character preview clip." }, { kind: "block", block: blobBlock.id }] })
  const envelope = put(
    Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "block", block: sent.id }] },
      provenance: sendProvenance("run/line-1", true),
      parents: [sent.id],
    }),
  )
  const projected = projectReference(read, envelope.id)
  assert.ok(isJsonObject(projected))
  assert.equal(projected["from"], "run/line-1", "the sender is a provenance fact, stated in-band")
  // §7.5 THE ASKED ANSWER RETURNS: the projection teaches the
  // MECHANISM — how the answer travels — never begs for one.
  assert.ok(String(projected["reply"]).includes("write your answer and rest"), "the projection leads with the resting road — an eager model once read sys_send-first and hand-forwarded a memory-spelled digest")
  assert.ok(String(projected["reply"]).includes("never a block id from memory"), "the digest temptation is convicted at the point of choice")
  const onewayEnvelope = put(
    Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "block", block: sent.id }] },
      provenance: sendProvenance("run/line-1", false),
      parents: [sent.id],
    }),
  )
  const onewayProjected = projectReference(read, onewayEnvelope.id)
  assert.ok(isJsonObject(onewayProjected) && onewayProjected["reply"] === undefined, "a one-way send states only its sender")
  const parts = projected["parts"]
  assert.ok(Array.isArray(parts))
  const words = parts.find((p) => isJsonObject(p) && p["kind"] === "text") as { text?: string }
  assert.ok(typeof words?.text === "string" && words.text.includes("64-character preview clip"), "the inner message projects WHOLE \u2014 a wrapping layer once clipped it to its preview")
  // the delivery wrap (compose mints it) sees the envelope one deep \u2014 the sent message's blob must still expose
  const exposed = exposedMediaDescriptors(read, [{ kind: "block", block: envelope.id }])
  assert.deepEqual(exposed.map((b) => b.id), [blobBlock.id], "the envelope spends no media depth \u2014 projection and exposure cannot drift")
})
