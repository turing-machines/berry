import assert from "node:assert/strict"
import test from "node:test"
import type { Response } from "openai/resources/responses/responses"
import { responsesGeneration, responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { OpenRouterModel } from "../adapters/models/openrouter/openrouter-model.ts"
import type { Context } from "../model.ts"
import { addressLabel } from "../model.ts"
import { ModelUnavailable } from "../model.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"

const identity = { provider: "openrouter" as const, model: "fixture", endpoint: "https://provider.invalid/v1", modalities: { input: ["text", "image"] as const, output: ["text"] as const } }
const message = { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "partial" }] }
const call = { type: "function_call", call_id: "native", status: "completed", name: "store", arguments: '{"value":1}' }
const response = (value: unknown) => responsesGeneration(identity, value as Response)

test("catalog capability enables native Responses output only for a declared schema on a turn that cannot call a tool, through both endpoints", async () => {
  const schema = { type: "object", required: ["answer"], additionalProperties: false, properties: { answer: { type: "integer" } } }
  const store = { name: "store", description: "Store a value", parameters: { type: "object", properties: {} } }
  for (const protocol of ["openai", "openrouter"]) for (const capability of [undefined, false, true]) for (const structured of [false, true]) for (const turn of ["bare", "tools", "return"] as const) {
    const catalog = ModelCatalog.fromText(JSON.stringify({ providers: { p: { protocol, auth_env: "TEST_KEY" } }, models: {
      m: { provider: "p", wire: "fixture", max_output: 100, modalities: { input: ["text"], output: ["text"] }, structured_output: capability,
        ...(protocol === "openrouter" ? { upstream: ["TestHost"] } : {}) },
    } }))
    let request: Record<string, unknown> = {}
    const factory = new ModelFactory({ catalog, authority: () => ({ environment: { TEST_KEY: "fixture" } }), maxAttempts: 1, maxRequestBytes: 100000, timeoutMs: 1000,
      fetch: async (_url, options) => {
        request = JSON.parse(String(options?.body))
        return new globalThis.Response(JSON.stringify({ id: "ok", status: "completed", output: [message] }), { headers: { "content-type": "application/json" } })
      },
    })
    // A strict schema binds the whole output: a turn that can call a tool keeps the schema in its instructions alone.
    const enabled = capability === true && structured && turn !== "tools"
    await factory.create("m").generate({ request: "structured", system: "Answer", messages: [], tools: turn === "bare" ? [] : [store], addresses: [],
      ...(turn === "return" ? { toolChoice: "none" as const } : {}), ...(structured ? { responseSchema: schema } : {}) })
    assert.deepEqual(request["text"], enabled ? { format: { type: "json_schema", name: "result", schema, strict: true } } : undefined)
    if (protocol === "openrouter") assert.deepEqual(request["provider"], { order: ["TestHost"], allow_fallbacks: true, require_parameters: true })
    assert.equal(String(request["instructions"]).includes(JSON.stringify(schema)), structured, "runtime's schema instructions remain on either path")
  }
})

test("empty gateway failures remain one generation until recovery; exhaustion is safe to display", { timeout: 10000 }, async () => {
  const context: Context = { request: "gateway", system: "instructions", messages: [], tools: [], addresses: [] }
  const keys: string[] = []
  const create = (maxAttempts: number, patienceMs?: number) => new OpenRouterModel({ ...identity, key: "fixture", maxOutput: 8,
    maxRequestBytes: 100000, maxAttempts, timeoutMs: 1000, ...(patienceMs === undefined ? {} : { patienceMs }),
    fetch: async (_url, options) => {
      keys.push(new Headers(options?.headers).get("idempotency-key")!)
      if (keys.length <= 3) return new Response(null, { status: 502 })
      return new Response(JSON.stringify({ id: "ok", status: "completed", output: [message] }), { headers: { "content-type": "application/json" } })
    },
  })
  assert.equal((await create(4).generate(context)).finishReason, "stop")
  assert.equal(keys.length, 4)
  assert.equal(new Set(keys).size, 1, "retries cannot mint new paid operations")
  keys.length = 0
  await assert.rejects(create(12, 1).generate(context), error => {
    assert.ok(error instanceof ModelUnavailable)
    assert.doesNotMatch(error.message, /502|no body/)
    assert.match(String(error.cause), /502/)
    return true
  })
  assert.equal(keys.length, 1, "the remaining patience cannot accommodate another delay")
})

test("a replay the gateway cannot resolve continues under a fresh operation identity", async () => {
  const context: Context = { request: "unresolved", system: "instructions", messages: [], tools: [], addresses: [] }
  const keys: string[] = []
  const model = new OpenRouterModel({ ...identity, key: "fixture", maxOutput: 8, maxRequestBytes: 100000, maxAttempts: 4, timeoutMs: 1000, patienceMs: 5000, fetch: async (_url, init) => {
    keys.push(String(new Headers(init?.headers as never).get("idempotency-key")))
    if (keys.length === 1) return new Response(null, { status: 502 })
    if (keys.length === 2) return new Response(JSON.stringify({ error: { code: "operation_unresolved", type: "inference_error", message: "operation_unresolved", retryable: false } }), { status: 409, headers: { "content-type": "application/json" } })
    return new Response(JSON.stringify({ id: "ok", status: "completed", output: [message] }), { headers: { "content-type": "application/json" } })
  } })
  const generation = await model.generate(context)
  assert.deepEqual(generation.items, [{ kind: "text", text: "partial" }])
  assert.equal(keys.length, 3)
  assert.equal(keys[0], keys[1], "the replay keeps the identity of the attempt whose outcome the gateway lost")
  assert.notEqual(keys[1], keys[2], "an unresolved replay is the gateway's exposure; the generation continues under a fresh identity")
})

test("retry respects the provider minimum and cancellation interrupts its wait", async () => {
  const context: Context = { request: "retry-after", system: "instructions", messages: [], tools: [], addresses: [] }
  let attempts = 0
  const model = new OpenRouterModel({ ...identity, key: "fixture", maxOutput: 8, maxRequestBytes: 100000,
    maxAttempts: 12, timeoutMs: 1000, patienceMs: 1000, fetch: async () => {
      attempts++
      return new Response(null, { status: 503, headers: { "retry-after": "60" } })
    },
  })
  await assert.rejects(model.generate(context), ModelUnavailable)
  assert.equal(attempts, 1, "cannot retry sooner than Retry-After or beyond patience")
  const controller = new AbortController()
  const waiting = new OpenRouterModel({ ...identity, key: "fixture", maxOutput: 8, maxRequestBytes: 100000,
    maxAttempts: 12, timeoutMs: 1000, patienceMs: 60000, fetch: async () => {
      attempts++
      setTimeout(() => controller.abort(), 20)
      return new Response(null, { status: 502 })
    },
  })
  await assert.rejects(waiting.generate(context, controller.signal), error => (error as Error).name === "AbortError")
  assert.equal(attempts, 2)
})

test("a refusal the gateway names retryable is generated again as a new operation, and explicit non-retryable errors stop", async () => {
  const context: Context = { request: "identity", system: "instructions", messages: [], tools: [], addresses: [] }
  for (const streaming of [false, true]) {
    const keys: string[] = []
    let refuse = false
    const model = new OpenRouterModel({ key: "fixture", model: "fixture", maxOutput: 128,
      maxRequestBytes: 100_000, maxAttempts: 3, timeoutMs: 5000, ...(streaming ? { streamIdleMs: 1000 } : {}),
      fetch: async (_url, options) => {
        keys.push(new Headers(options?.headers).get("idempotency-key")!)
        if (refuse || keys.length === 1) return new Response(JSON.stringify({ error: { message: "refused", retryable: !refuse } }), { status: 503, headers: { "content-type": "application/json" } })
        const result = { id: "result", status: "completed", output: [message] }
        return new Response(streaming ? `data: ${JSON.stringify({ type: "response.completed", response: result })}\n\n` : JSON.stringify(result), { headers: { "content-type": streaming ? "text/event-stream" : "application/json" } })
      },
    })
    assert.equal((await model.generate(context)).finishReason, "stop")
    assert.equal(keys.length, 2)
    assert.match(keys[0]!, /^[a-f0-9-]{36}$/)
    // The gateway's own `retryable: true` is its word that this operation has nothing more to give (never begun, or
    // dispatched once and failed by its provider): the next attempt is a new operation (retry.ts, gatewayFailure). A
    // transport failure with no such word keeps its identity, as the first test of this file holds.
    assert.notEqual(keys[0], keys[1])
    refuse = true
    await assert.rejects(model.generate(context), /refused/)
    assert.equal(keys.length, 3, "non-retryable 503 cannot enter a retry loop")
    assert.notEqual(keys[1], keys[2], "a new logical generation gets a fresh operation")
  }
})

test("Responses statuses cannot turn provider failure or a partial batch into successful execution", () => {
  assert.equal(response({ status: "completed", output: [call] }).finishReason, "tool")
  assert.equal(response({ status: "completed", output: [message] }).finishReason, "stop")
  const limited = response({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message] })
  assert.equal(limited.finishReason, "limit")
  assert.deepEqual(limited.items, [{ kind: "text", text: "partial" }])
  for (const value of [
    { status: "failed", error: { code: "server_error" }, output: [] },
    { status: "queued", output: [] },
    { status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [] },
    { status: "completed", output: [call, call] },
    { status: "completed", output: [{ type: "unknown_action" }] },
  ]) assert.throws(() => response(value))
  assert.deepEqual(response({ status: "completed", output: [{ ...message, content: [{ type: "refusal", refusal: "Cannot do that." }] }] }).items, [{ kind: "text", text: "Cannot do that." }])
  // Complete calls are made under a cut: a call whose argument arrived whole before the limit is an act and is
  // executed; the generation's limit names the cut so the output event and the window carry it after the receipts.
  const cut = response({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message, call] })
  assert.equal(cut.finishReason, "tool")
  assert.deepEqual(cut.items, [{ kind: "text", text: "partial" }, { kind: "call", tool: call.name, arguments: JSON.parse(call.arguments) }], "the words and the whole call ride")
  assert.match(cut.limit ?? "", /^the output limit cut this generation after 1 complete call, which is made; make a call shorter/)
  // A call cut mid-argument is never read, whatever status the provider gives the cut item: it is dropped and named.
  const torn = response({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message, { ...call, status: "in_progress", arguments: '{"value":"abc' }] })
  assert.equal(torn.finishReason, "limit")
  assert.deepEqual(torn.items, [{ kind: "text", text: "partial" }], "the words that streamed are kept; the cut call is not")
  assert.match(torn.limit ?? "", new RegExp(`the call to ${call.name} at 13 characters of its argument was not executed; its received argument text is retained as a bounded draft`))
  // The argument text is the fact and the item's status a label: a call the provider marks incomplete whose argument
  // is whole JSON is made; a call marked completed whose argument is cut is lost.
  const labelled = response({ status: "completed", output: [{ ...call, status: "incomplete" }] })
  assert.equal(labelled.finishReason, "tool")
  assert.deepEqual(labelled.items, [{ kind: "call", tool: call.name, arguments: JSON.parse(call.arguments) }])
  const partial = response({ status: "completed", output: [{ ...call, status: "incomplete", arguments: '{"value":' }] })
  assert.equal(partial.finishReason, "limit", "a completed response whose only call did not arrive whole executes nothing")
  assert.deepEqual(partial.items, [])
  // a cut the repair cannot mend (a brace inside the cut string), spelled completed by the router: minimax 9j mips step 19
  const mislabelled = response({ status: "completed", output: [{ ...call, arguments: '{"path":"x.c","text":"x = \\"q\\"; {' }] })
  assert.equal(mislabelled.finishReason, "limit")
  assert.deepEqual(mislabelled.items, [], "an argument text that is not whole JSON is a cut call whatever status the provider spells, never a fault")
  assert.match(mislabelled.limit ?? "", /did not arrive whole \(status completed\)/, "the rejection says what the codec saw, not the limit it cannot see")
  assert.doesNotMatch(mislabelled.limit ?? "", /output limit/)
  const mended = response({ status: "completed", output: [{ ...call, arguments: '{"path":"x.c","text":"int main() { return 0; }' }] })
  assert.equal(mended.finishReason, "limit", "a cut that a repair could close is still a cut: repaired, it would write a truncated file in silence")
})

test("a text-only model receives a media part's label, never its bytes", () => {
  const context: Context = { request: "request", system: "instructions", tools: [], addresses: [], messages: [
    { role: "user", content: [{ kind: "text", text: "what is this" }, { kind: "data", address: "picture", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }] },
  ] }
  const seeing = responsesInput(context, identity)
  assert.ok(seeing[0]?.type === "message" && Array.isArray(seeing[0].content))
  assert.deepEqual((seeing[0].content as { type: string }[]).map(part => part.type), ["input_text", "input_text", "input_text", "input_image"])
  const blind = responsesInput(context, { ...identity, modalities: { input: ["text"], output: ["text"] } })
  assert.ok(blind[0]?.type === "message" && Array.isArray(blind[0].content))
  assert.deepEqual(blind[0].content, [
    { type: "input_text", text: "what is this" },
    { type: "input_text", text: addressLabel("sha256:picture") },
    { type: "input_text", text: "image/png (3 bytes; this model endpoint does not accept native image input in this format. The complete file is stored at the address above, but its contents are not shown.)" },
  ])
})

test("Responses pairs addressed media results with their actual function call", () => {
  const context: Context = { request: "request", system: "instructions", tools: [], addresses: [], messages: [
    { role: "assistant", content: [], calls: [{ id: "request:0", tool: "capture", args: {} }] },
    { role: "tool", call: "request:0", address: "sha256:result", content: [
      { kind: "text", text: '{"address":"sha256:result"}' },
      { kind: "data", address: "image", mediaType: "image/png", data: new Uint8Array([1, 2]) },
    ] },
  ] }
  const wire = responsesInput(context, identity)
  assert.deepEqual(wire[0], { type: "function_call", call_id: "call_0", name: "capture", arguments: "{}" })
  assert.deepEqual(wire[1], { type: "function_call_output", call_id: "call_0", output: [
    { type: "input_text", text: addressLabel("sha256:result") },
    { type: "input_text", text: '{"address":"sha256:result"}' },
    { type: "input_text", text: addressLabel("sha256:image") },
    { type: "input_text", text: "image/png" },
    { type: "input_image", image_url: "data:image/png;base64,AQI=" },
  ] })
  assert.throws(() => responsesInput({ ...context, messages: [...context.messages, context.messages[1]!] }, identity), /no pending provider call/)
})

test("a host that numbers its calls afresh in every response has a repeated ID named anew at replay, the call and its output alike", () => {
  // DeepInfra and Sail Research on deepseek-v4-flash (2026-09-24): every reply's first call was call_0, and the next
  // request died with "Responses history has a duplicate call ID".
  const turn = (call: string) => response({ status: "completed", output: [{ type: "function_call", id: `fc_${call}`, call_id: "call_0", name: "exec", arguments: "{}", status: "completed" }] }).continuation!
  const context: Context = { request: "request", system: "instructions", tools: [], addresses: [], messages: [
    { role: "assistant", content: [], calls: [{ id: "first:0", tool: "exec", args: {} }], continuation: { ...turn("a"), address: "one" } },
    { role: "tool", call: "first:0", address: "sha256:one", content: [{ kind: "text", text: "one" }] },
    { role: "assistant", content: [], calls: [{ id: "second:0", tool: "exec", args: {} }], continuation: { ...turn("b"), address: "two" } },
    { role: "tool", call: "second:0", address: "sha256:two", content: [{ kind: "text", text: "two" }] },
  ] }
  const wire = responsesInput(context, identity) as unknown as readonly Readonly<Record<string, unknown>>[]
  const calls = wire.filter(item => item["type"] === "function_call").map(item => item["call_id"])
  const outputs = wire.filter(item => item["type"] === "function_call_output").map(item => item["call_id"])
  assert.equal(calls[0], "call_0", "a history without repeats is sent as it was")
  assert.notEqual(calls[1], "call_0")
  assert.deepEqual(outputs, calls, "each output answers its own call")
  assert.equal(wire.find(item => item["type"] === "function_call" && item["id"] === "fc_b")?.["call_id"], calls[1], "the replayed call keeps its item and takes the new ID")
})

test("Responses replay drops incompatible content and preserves native phase for unchanged content", async () => {
  const output = [{ type: "message", id: "msg_native", role: "assistant", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] }]
  const generation = response({ status: "completed", output })
  assert.ok(generation.continuation)
  const context: Context = { request: "request", system: "instructions", tools: [], addresses: [], messages: [
    { role: "assistant", content: [{ kind: "text", text: "done" }], continuation: { ...generation.continuation, address: "state" } },
    { role: "user", content: [{ kind: "text", text: "continue" }] },
  ] }
  assert.deepEqual(responsesInput(context, identity)[0], output[0])
  const altered: Context = { ...context, messages: context.messages.map(item => item.role === "assistant" ? { ...item, content: [{ kind: "text", text: "changed" }] } : item) }
  assert.deepEqual(responsesInput(altered, identity)[0], { type: "message", role: "assistant", content: "changed" })
  let requests = 0
  const model = new OpenRouterModel({ ...identity, key: "fixture", maxOutput: 100, maxRequestBytes: 100_000, maxAttempts: 1, timeoutMs: 1000, fetch: async (url, init) => {
    requests++
    assert.equal(String(url), `${identity.endpoint}/responses`)
    const body = JSON.parse(String(init?.body))
    assert.equal(body.instructions, "instructions")
    assert.equal(body.messages, undefined)
    assert.equal(body.previous_response_id, undefined)
    assert.equal(body.store, false)
    return new globalThis.Response(JSON.stringify({ status: "failed", error: { code: "server_error" } }), { headers: { "content-type": "application/json" } })
  } })
  await assert.rejects(model.generate(context), error => error instanceof ModelUnavailable && /Responses error: server_error/.test(String((error.cause as Error).message)))
  assert.equal(requests, 1)
})

test("a provider's denial that names its policy, not the request, is retried within the attempt bound; a denial of the key is not", async () => {
  const attempts = new Map<string, number>()
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body))
    const id = body.input[0].content
    const attempt = (attempts.get(id) ?? 0) + 1
    attempts.set(id, attempt)
    if (id === "policy" && attempt === 1) return new Response(JSON.stringify({ error: { message: "Access denied by security policy." } }), { status: 403, headers: { "content-type": "application/json" } })
    if (id === "key") return new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 403, headers: { "content-type": "application/json" } })
    return new Response(JSON.stringify({ id, status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "went on" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const model = new OpenRouterModel({ maxRequestBytes: 8 * 1024 * 1024, key: "fixture", model: "fixture", maxOutput: 8, maxAttempts: 3, timeoutMs: 1_000, fetch })
  const ask = (id: string): Context => ({ request: id, system: "S", messages: [{ role: "user", content: [{ kind: "text", text: id }] }], tools: [], addresses: [] })
  const generation = await model.generate(ask("policy"))
  assert.deepEqual(generation.items, [{ kind: "text", text: "went on" }], "the road's transient is retried and the generation goes on")
  assert.equal(attempts.get("policy"), 2)
  await assert.rejects(model.generate(ask("key")), /invalid api key|403/, "a denial of the request itself is not a transient")
  assert.equal(attempts.get("key"), 1, "no retry on a denial that names the key")
})

test("the router's schema flavor states a type on every node and items on every array", async () => {
  let body: Readonly<Record<string, unknown>> | undefined
  const fetch = (async (_input: string | URL | Request, init?: RequestInit): Promise<globalThis.Response> => {
    body = parseJson(String(init?.body)) as Readonly<Record<string, unknown>>
    return new globalThis.Response(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }), { headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  const model = new OpenRouterModel({ maxRequestBytes: 8 * 1024 * 1024, key: "key", model: "fixture", maxOutput: 8, maxAttempts: 1, timeoutMs: 1000, fetch })
  await model.generate({ request: "request", system: "SYSTEM", addresses: [], messages: [{ role: "user", content: [{ kind: "text", text: "go" }] }], tools: [
    { name: "store", description: "any value", parameters: { type: "object", additionalProperties: false, required: ["value"], properties: { value: {}, list: { type: "array" }, names: { type: "array", items: { type: "string" } } } } },
  ] })
  const tools = body?.["tools"] as readonly Readonly<{ parameters: { properties: Record<string, Record<string, unknown>> } }>[]
  const { value, list, names } = tools[0]!.parameters.properties
  const every = ["null", "boolean", "number", "string", "array", "object"]
  assert.deepEqual(value!["type"], every, "an unconstrained value names every type")
  assert.deepEqual(value!["items"], { type: every, items: { type: every.filter(type => type !== "array") } }, "and items to a bounded depth, each with a type (Google refuses an array without items)")
  assert.deepEqual(list!["items"], { type: every, items: { type: every.filter(type => type !== "array") } }, "a bare array gets the same items")
  assert.deepEqual(names, { type: "array", items: { type: "string" } }, "declared items stand as written")
})

test("native replay keeps its reasoning and gives back the words as the record admitted them, never their margin", () => {
  // Stan staging trace 2026-09-23: replayed raw, the chat's own margins grew from 0 to 25 newlines turn by turn.
  const output = [
    { type: "reasoning", id: "rs_native", summary: [], content: [{ type: "reasoning_text", text: "plan" }] },
    { type: "message", id: "msg_native", role: "assistant", status: "completed", content: [{ type: "output_text", text: "\n\nSee [docs](https://example.com) now\n", annotations: [{ type: "url_citation", start_index: 6, end_index: 30, url: "https://example.com", title: "docs" }] }] },
  ]
  const generation = response({ status: "completed", output })
  assert.ok(generation.continuation)
  const context: Context = { request: "request", system: "instructions", tools: [], addresses: [], messages: [
    { role: "assistant", content: [{ kind: "text", text: "See [docs](https://example.com) now" }], continuation: { ...generation.continuation, address: "state" } },
    { role: "user", content: [{ kind: "text", text: "continue" }] },
  ] }
  const wire = responsesInput(context, identity)
  assert.deepEqual(wire[0], output[0], "the reasoning rides natively")
  assert.deepEqual(wire[1], { ...output[1], content: [{ type: "output_text", text: "See [docs](https://example.com) now", annotations: [{ type: "url_citation", start_index: 4, end_index: 28, url: "https://example.com", title: "docs" }] }] })
})

test("native replay trims the words' outer margin only, keeping the break between two parts", () => {
  const output = [{ type: "message", id: "msg_parts", role: "assistant", status: "completed", content: [
    { type: "output_text", text: "\n\nAll done in another order.\n", annotations: [] },
    { type: "output_text", text: "{\"total\":385}\n\n", annotations: [] },
  ] }]
  const generation = response({ status: "completed", output })
  assert.ok(generation.continuation)
  const context: Context = { request: "request", system: "instructions", tools: [], addresses: [], messages: [
    { role: "assistant", content: [{ kind: "text", text: "All done in another order.\n" }, { kind: "text", text: "{\"total\":385}" }], continuation: { ...generation.continuation, address: "state" } },
    { role: "user", content: [{ kind: "text", text: "continue" }] },
  ] }
  assert.deepEqual(responsesInput(context, identity)[0], { ...output[0], content: [
    { type: "output_text", text: "All done in another order.\n", annotations: [] },
    { type: "output_text", text: "{\"total\":385}", annotations: [] },
  ] })
})
