import assert from "node:assert/strict"
import test from "node:test"
import type { Context } from "../model.ts"
import { ModelUnavailable, REASONING_WALL_REASON } from "../model.ts"
import { AnthropicModel } from "../adapters/models/anthropic/anthropic-model.ts"
import { anthropicGeneration, anthropicMessages } from "../adapters/models/anthropic/anthropic-codec.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import type { Json } from "../utils/json.ts"

type Block = Readonly<{ type: "text"; text: string }> | Readonly<{ type: "tool_use"; id: string; name: string; json: string; cut?: true }> | Readonly<{ type: "thinking"; thinking: string; signature: string }>
type Usage = Readonly<{ input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }>

/** The Messages API's stream, event by event, as the SDK reads it. */
const events = (blocks: readonly Block[], stop: string | null = "end_turn", usage: Usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 4 }, details?: Json): Json[] => {
  const out: Json[] = [{ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5", content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }]
  blocks.forEach((block, index) => {
    if (block.type === "text") { out.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }) }
    else if (block.type === "thinking") { out.push({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } }, { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: block.thinking } }, { type: "content_block_delta", index, delta: { type: "signature_delta", signature: block.signature } }) }
    else {
      out.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } }, { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: block.json } })
      if (block.cut) return
    }
    out.push({ type: "content_block_stop", index })
  })
  out.push({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null, ...(details === undefined ? {} : { stop_details: details }) }, usage: { output_tokens: usage.output_tokens } }, { type: "message_stop" })
  return out
}
const sse = (held: readonly Json[]): Response => new Response(held.map(event => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } })
const body = (init: RequestInit | undefined): Record<string, Json> => JSON.parse(String(init?.body)) as Record<string, Json>

const fixture = (respond: (request: Record<string, Json>, attempt: number, init: RequestInit | undefined) => Response | Promise<Response>, extra: Partial<ConstructorParameters<typeof AnthropicModel>[0]> = {}) => {
  const requests: Record<string, Json>[] = []
  const model = new AnthropicModel({ key: "sk-ant-fixture", model: "claude-opus-5", maxOutput: 4096, maxRequestBytes: 8 * 1024 * 1024, maxAttempts: 3, timeoutMs: 5000, patienceMs: 5000,
    modalities: { input: ["text", "image", "file"], output: ["text"] }, addressFormat: "xml", ...extra,
    fetch: async (_input, init) => { const request = body(init); requests.push(request); return respond(request, requests.length, init) } })
  return { model, requests }
}
const store = { name: "store", description: "Store a value", parameters: { type: "object", properties: { value: { type: "string" } } }, address: "sha256:" + "a".repeat(64) }
const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

test("native Messages output preserves the schema on a turn that cannot call a tool and combines format with reasoning effort", async () => {
  const schema = { type: "object", required: ["answer"], properties: { answer: { type: "string" } }, additionalProperties: false }
  for (const capability of [undefined, false, true]) for (const structured of [false, true]) for (const effort of ["none", "high"] as const) for (const turn of ["bare", "tools", "return"] as const) {
    const { model, requests } = fixture(() => sse(events([{ type: "text", text: '{"answer":"ok"}' }])), { ...(capability === undefined ? {} : { structuredOutput: capability }) })
    await model.generate({ request: "structured", system: "Answer", messages: [], tools: turn === "bare" ? [] : [store], addresses: [],
      ...(turn === "return" ? { toolChoice: "none" as const } : {}), ...(structured ? { responseSchema: schema } : {}) }, undefined, { reasoningEffort: effort })
    const config = { ...(effort === "none" ? {} : { effort }), ...(capability === true && structured && turn !== "tools" ? { format: { type: "json_schema", schema } } : {}) }
    assert.deepEqual(requests[0]!["output_config"], Object.keys(config).length ? config : undefined)
    assert.equal(((requests[0]!["tools"] as unknown[] | undefined) ?? []).length, turn === "bare" ? 0 : 1, "structured answers keep model-selected tools")
    assert.equal(String((requests[0]!["system"] as { text: string }[])[0]!.text).includes(JSON.stringify(schema)), structured, "the schema stays in the instructions either way")
  }
})

test("the request is the window as the Messages API takes it: cached instructions, tools with their schemas, alternating turns with results first, thinking adaptive at the effort", async () => {
  const { model, requests } = fixture(() => sse(events([{ type: "text", text: "Stored." }])))
  const context: Context = {
    request: "r1", system: "You are Berry.", systemAddress: "sha256:" + "b".repeat(64), addresses: ["sha256:" + "b".repeat(64), store.address], tools: [store],
    messages: [
      { role: "user", content: [{ kind: "text", text: "Keep this picture" }, { kind: "data", address: "c".repeat(64), data: picture, mediaType: "image/png", name: "shape.png" }] },
      { role: "assistant", content: [{ kind: "text", text: "Storing." }], calls: [{ id: "call-1", tool: "store", args: { value: "kept" } }] },
      { role: "tool", call: "call-1", address: "sha256:" + "d".repeat(64), content: [{ kind: "text", text: "stored at sha256:dddd" }] },
      { role: "user", source: "machine", observation: true, content: [{ kind: "text", text: "the clock: 12:00" }] },
    ],
  }
  const generation = await model.generate(context, undefined, { reasoningEffort: "high" })
  assert.deepEqual(generation.items, [{ kind: "text", text: "Stored." }])
  assert.equal(generation.finishReason, "stop")
  const request = requests[0]!
  assert.equal(request["model"], "claude-opus-5")
  assert.equal(request["max_tokens"], 4096)
  assert.equal(request["stream"], true)
  const system = request["system"] as { text: string; cache_control: Json }[]
  assert.match(system[0]!.text, /You are Berry\./)
  assert.deepEqual(system[0]!.cache_control, { type: "ephemeral" }, "the instructions are the cached prefix")
  const tools = request["tools"] as { name: string; description: string; input_schema: Json }[]
  assert.equal(tools[0]!.name, "store")
  assert.match(tools[0]!.description, /Store a value/)
  assert.deepEqual(tools[0]!.input_schema, store.parameters)
  assert.deepEqual(request["thinking"], { type: "adaptive", display: "summarized" })
  assert.deepEqual(request["output_config"], { effort: "high" })
  const messages = request["messages"] as { role: string; content: Record<string, Json>[] }[]
  assert.deepEqual(messages.map(message => message.role), ["user", "assistant", "user"], "every turn that is not the model's joins one user turn")
  assert.equal(messages[0]!.content.find(block => block["type"] === "image")?.["source"] && (messages[0]!.content.find(block => block["type"] === "image")!["source"] as Record<string, Json>)["media_type"], "image/png")
  assert.deepEqual(messages[1]!.content.map(block => block["type"]), ["text", "tool_use"])
  const use = messages[1]!.content[1]!
  assert.equal(use["name"], "store")
  assert.deepEqual(use["input"], { value: "kept" })
  const results = messages[2]!.content
  assert.equal(results[0]!["type"], "tool_result", "a call's result comes first in the turn")
  assert.equal(results[0]!["tool_use_id"], use["id"])
  assert.match(JSON.stringify(results[0]!["content"]), /stored at/)
  assert.equal(results.at(-1)!["type"], "text", "the observation that followed the result joins the same turn")
  assert.deepEqual(results.at(-1)!["cache_control"], { type: "ephemeral" }, "the newest user block moves the cache breakpoint forward")
  assert.equal(generation.usage?.input, 14, "every input token the model read, the cached prefix among them")
  assert.equal(generation.usage?.cached, 4)
  assert.equal(generation.usage?.output, 5)
  assert.equal(generation.usage?.model, "claude-opus-5")
})

test("effort none leaves the model's default where no floor stands, and the floor keeps thinking on; tool_choice none rides the return cycle", async () => {
  const bare = fixture(() => sse(events([{ type: "text", text: "ok" }])))
  await bare.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }], tools: [store], addresses: [], toolChoice: "none" }, undefined, { reasoningEffort: "none" })
  assert.equal(bare.requests[0]!["thinking"], undefined)
  assert.equal(bare.requests[0]!["output_config"], undefined)
  assert.deepEqual(bare.requests[0]!["tool_choice"], { type: "none" })
  const floored = fixture(() => sse(events([{ type: "text", text: "ok" }])), { reasoningFloor: "low" })
  await floored.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }], tools: [], addresses: [] }, undefined, { reasoningEffort: "none" })
  assert.deepEqual(floored.requests[0]!["thinking"], { type: "adaptive", display: "summarized" })
  assert.deepEqual(floored.requests[0]!["output_config"], { effort: "low" })
  assert.equal(floored.requests[0]!["tools"], undefined, "no tools, no tools field")
})

test("a generation's native content is the continuation: replayed whole on the same model, thinking and signature with it, and its tool use ids answer the results", async () => {
  const { model, requests } = fixture(() => sse(events([{ type: "thinking", thinking: "Consider.", signature: "sig-1" }, { type: "text", text: "Let me store it." }, { type: "tool_use", id: "toolu_native", name: "store", json: '{"value":"kept"}' }], "tool_use")))
  const first: Context = { request: "r1", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "store kept" }] }], tools: [store], addresses: [store.address] }
  const generation = await model.generate(first)
  assert.equal(generation.finishReason, "tool")
  assert.deepEqual(generation.items, [{ kind: "text", text: "Let me store it." }, { kind: "call", tool: "store", arguments: { value: "kept" } }])
  assert.ok(generation.continuation !== undefined)
  const second: Context = { ...first, request: "r2", messages: [
    ...first.messages,
    { role: "assistant", address: "sha256:" + "e".repeat(64), content: [{ kind: "text", text: "Let me store it." }], calls: [{ id: "call-1", tool: "store", args: { value: "kept" } }], continuation: { ...generation.continuation, address: "sha256:" + "f".repeat(64) } },
    { role: "tool", call: "call-1", address: "sha256:" + "d".repeat(64), content: [{ kind: "text", text: "stored" }] },
  ] }
  await model.generate(second)
  const turns = requests[1]!["messages"] as { role: string; content: Record<string, Json>[] }[]
  assert.deepEqual(turns[1]!.content, [{ type: "thinking", thinking: "Consider.", signature: "sig-1" }, { type: "text", text: "Let me store it." }, { type: "tool_use", id: "toolu_native", name: "store", input: { value: "kept" } }], "the turn stands as the model wrote it, no label inside it")
  assert.equal(turns[2]!.content[0]!["tool_use_id"], "toolu_native")
  // Words the record holds otherwise are spelled from the window, with their address, and a call gets a fresh id.
  const foreign = anthropicMessages({ ...second, messages: [second.messages[0]!, { role: "assistant", address: "sha256:" + "e".repeat(64), content: [{ kind: "text", text: "Other words." }], calls: [{ id: "call-1", tool: "store", args: { value: "v" } }] }, second.messages[2]!] }, { model: "claude-opus-5", endpoint: "https://api.anthropic.com" }, "xml")
  const blocks = (turn: number): Record<string, Json>[] => foreign[turn]!.content as unknown as Record<string, Json>[]
  assert.deepEqual(blocks(1).map(block => block["type"]), ["text", "text", "text", "tool_use"], "the label, the words, the closing tag, the call")
  assert.match(String(blocks(1)[0]!["text"]), /^<block address="sha256:e+">$/)
  assert.equal(blocks(1)[1]!["text"], "Other words.")
  assert.equal(blocks(1)[3]!["id"], "toolu_0")
  assert.equal(blocks(2)[0]!["tool_use_id"], "toolu_0")
})

test("cuts are named: the output limit, a tool use whose input did not close, a refusal, the reasoning wall", async () => {
  const cut = fixture(() => sse(events([{ type: "text", text: "Writing" }, { type: "tool_use", id: "t", name: "store", json: '{"value":"lo', cut: true }], "max_tokens")))
  const limited = await cut.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [store], addresses: [] })
  assert.equal(limited.finishReason, "limit")
  assert.deepEqual(limited.items, [{ kind: "text", text: "Writing" }])
  assert.equal(limited.cause, "max_output_tokens")
  assert.match(limited.limit!, /the output limit cut this generation; the call to store at 12 characters of its argument was not executed/)
  assert.match(new TextDecoder().decode(limited.draft), /"tool":"store"/)
  const refused = fixture(() => sse(events([], "refusal", undefined, { type: "refusal", category: "cyber", explanation: "not this" })))
  const declined = await refused.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [], addresses: [] })
  assert.equal(declined.finishReason, "stop")
  assert.deepEqual(declined.items, [{ kind: "text", text: "The model declined to continue (cyber: not this)." }])
  // A stream that only thinks past the wall: the generation ends as an empty limited one, the reasoning kept.
  // The fixture's body ends when the request is aborted, as a real transport's does.
  const stalled = fixture((_request, _attempt, init) => new Response(new ReadableStream({ start(controller) {
    const encoder = new TextEncoder()
    for (const event of events([{ type: "thinking", thinking: "deep thought ", signature: "s" }]).slice(0, 3)) controller.enqueue(encoder.encode(`event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`))
    init?.signal?.addEventListener("abort", () => controller.error(new DOMException("The operation was aborted.", "AbortError")))
  } }), { status: 200, headers: { "content-type": "text/event-stream" } }))
  const walled = await stalled.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [], addresses: [] }, undefined, { reasoningWallMs: 150 })
  assert.equal(walled.finishReason, "limit")
  assert.equal(walled.limit, REASONING_WALL_REASON)
  assert.equal(walled.hidden, "deep thought ")
})

test("an overloaded API is retried within the attempts; a bad request is not; a refused thinking block is dropped from the replay once", async () => {
  const overloaded = fixture((_request, attempt) => attempt < 3 ? new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), { status: 529, headers: { "content-type": "application/json" } }) : sse(events([{ type: "text", text: "ok" }])))
  assert.equal((await overloaded.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [], addresses: [] })).finishReason, "stop")
  assert.equal(overloaded.requests.length, 3)
  const exhausted = fixture(() => new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }), { status: 429, headers: { "content-type": "application/json" } }), { maxAttempts: 2 })
  await assert.rejects(exhausted.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [], addresses: [] }), (error: unknown) => error instanceof ModelUnavailable)
  assert.equal(exhausted.requests.length, 2)
  const bad = fixture(() => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "max_tokens too large" } }), { status: 400, headers: { "content-type": "application/json" } }))
  await assert.rejects(bad.model.generate({ request: "r", system: "s", messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [], addresses: [] }), /max_tokens too large/)
  assert.equal(bad.requests.length, 1, "a fault of the request is not retried")
  const continuation = anthropicGeneration({ model: "claude-opus-5", endpoint: "https://api.anthropic.com" }, { id: "m", content: [{ type: "thinking", thinking: "t", signature: "old" }, { type: "text", text: "Words." }], stopReason: "end_turn" }).continuation!
  const refused = fixture((_request, attempt) => attempt === 1 ? new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "thinking block signature is invalid" } }), { status: 400, headers: { "content-type": "application/json" } }) : sse(events([{ type: "text", text: "on" }])))
  const context: Context = { request: "r", system: "s", tools: [], addresses: [], messages: [
    { role: "user", content: [{ kind: "text", text: "go" }] },
    { role: "assistant", content: [{ kind: "text", text: "Words." }], continuation: { ...continuation, address: "sha256:" + "f".repeat(64) } },
    { role: "user", content: [{ kind: "text", text: "more" }] },
  ] }
  assert.equal((await refused.model.generate(context)).finishReason, "stop")
  assert.equal(refused.requests.length, 2)
  const before = (refused.requests[0]!["messages"] as { content: Record<string, Json>[] }[])[1]!.content.map(block => block["type"])
  const after = (refused.requests[1]!["messages"] as { content: Record<string, Json>[] }[])[1]!.content.map(block => block["type"])
  assert.deepEqual(before, ["thinking", "text"])
  assert.deepEqual(after, ["text"], "the turn stands by its words after the API refused its thinking")
})

test("the catalog's anthropic protocol builds the direct model, and refuses a live row", () => {
  const catalog = ModelCatalog.fromText(`providers:\n  anthropic:\n    protocol: anthropic\n    auth_env: ANTHROPIC_API_KEY\nmodels:\n  opus:\n    provider: anthropic\n    wire: claude-opus-5\n    modalities: {input: [text, image, file], output: [text]}\n    max_output: 128000\n    reasoning_floor: low\n`)
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: { ANTHROPIC_API_KEY: "sk-ant-x" } }), maxAttempts: 1, maxRequestBytes: 1024, timeoutMs: 1000, fetch: async () => new Response(null) })
  assert.ok(factory.create("opus") instanceof AnthropicModel)
  assert.throws(() => new ModelFactory({ catalog, authority: () => ({ environment: {} }), maxAttempts: 1, maxRequestBytes: 1024, timeoutMs: 1000, fetch: async () => new Response(null) }).create("opus"), /set ANTHROPIC_API_KEY/)
  assert.throws(() => ModelCatalog.fromText(`providers:\n  anthropic:\n    protocol: anthropic\n    auth_env: K\nmodels:\n  x:\n    provider: anthropic\n    wire: w\n    class: live\n    modalities: {input: [text, audio], output: [text, audio]}\n    max_output: 10\n`), /live requires a direct endpoint/)
})
