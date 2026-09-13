import assert from "node:assert/strict"
import test from "node:test"
import type { Response } from "openai/resources/responses/responses"
import { responsesGeneration, responsesInput } from "../adapters/responses-codec.ts"
import { ResponsesModel } from "../adapters/responses-model.ts"
import type { Context } from "../model.ts"
import { addressLabel } from "../model.ts"
import { decodeJson } from "../utils/json.ts"

const identity = { provider: "openrouter" as const, model: "fixture", endpoint: "https://provider.invalid/v1" }
const message = { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "partial" }] }
const call = { type: "function_call", call_id: "native", status: "completed", name: "store", arguments: '{"value":1}' }
const response = (value: unknown) => responsesGeneration(identity, value as Response)

test("MiniMax's split reasoning/tool envelope stays opaque while calls and original continuation remain exact", () => {
  const native = { ...identity, model: "minimax/minimax-m3" }
  const output = [
    { type: "reasoning", format: "unknown", content: [{ type: "reasoning_text", text: "I need to" }] },
    { ...message, content: [{ type: "output_text", text: "know how to run commands." }] },
    call,
    { ...message, content: [{ type: "output_text", text: "</think>" }] },
  ]
  const generation = responsesGeneration(native, { status: "completed", output } as unknown as Response)
  assert.deepEqual(generation.items, [{ kind: "call", tool: "store", arguments: { value: 1 } }])
  assert.deepEqual(decodeJson(generation.continuation!.data), { ...native, output })
  assert.equal(responsesGeneration(identity, { status: "completed", output } as unknown as Response).items.length, 3)
  const literal = responsesGeneration(native, { status: "completed", output: [output[0], output[3]] } as unknown as Response)
  assert.deepEqual(literal.items, [{ kind: "text", text: "</think>" }], "a literal marker is ordinary answer text outside the measured tool envelope")
  const prose = responsesGeneration(native, { status: "completed", output: [output[0], { ...message, content: [{ type: "output_text", text: "Use </think> here" }] }, call] } as unknown as Response)
  assert.equal(prose.items[0]?.kind, "text")
})

test("generation transport retries preserve an operation ID and explicit non-retryable errors stop", async () => {
  const context: Context = { request: "identity", system: "program", messages: [], tools: [], addresses: [] }
  for (const streaming of [false, true]) {
    const keys: string[] = []
    let refuse = false
    const model = new ResponsesModel({ provider: "openrouter", key: "fixture", model: "fixture", maxOutput: 128,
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
    assert.equal(keys[0], keys[1])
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
  const context: Context = { request: "request", system: "program", tools: [], addresses: [], messages: [
    { role: "user", content: [{ kind: "text", text: "what is this" }, { kind: "data", address: "picture", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }] },
  ] }
  const seeing = responsesInput(context, identity)
  assert.ok(seeing[0]?.type === "message" && Array.isArray(seeing[0].content))
  assert.deepEqual((seeing[0].content as { type: string }[]).map(part => part.type), ["input_text", "input_text", "input_text", "input_image"])
  const blind = responsesInput(context, { ...identity, vision: false })
  assert.ok(blind[0]?.type === "message" && Array.isArray(blind[0].content))
  assert.deepEqual(blind[0].content, [
    { type: "input_text", text: "what is this" },
    { type: "input_text", text: addressLabel("sha256:picture") },
    { type: "input_text", text: "image/png (3 bytes; this model takes no image input, so the bytes are not shown)" },
  ])
})

test("Responses pairs addressed media results with their actual function call", () => {
  const context: Context = { request: "request", system: "program", tools: [], addresses: [], messages: [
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

test("Responses replay drops incompatible content and preserves native phase for unchanged content", async () => {
  const output = [{ type: "message", id: "msg_native", role: "assistant", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "done", annotations: [] }] }]
  const generation = response({ status: "completed", output })
  assert.ok(generation.continuation)
  const context: Context = { request: "request", system: "program", tools: [], addresses: [], messages: [
    { role: "assistant", content: [{ kind: "text", text: "done" }], continuation: { ...generation.continuation, address: "state" } },
    { role: "user", content: [{ kind: "text", text: "continue" }] },
  ] }
  assert.deepEqual(responsesInput(context, identity)[0], output[0])
  const altered: Context = { ...context, messages: context.messages.map(item => item.role === "assistant" ? { ...item, content: [{ kind: "text", text: "changed" }] } : item) }
  assert.deepEqual(responsesInput(altered, identity)[0], { type: "message", role: "assistant", content: "changed" })
  let requests = 0
  const model = new ResponsesModel({ ...identity, key: "fixture", maxOutput: 100, maxRequestBytes: 100_000, maxAttempts: 1, timeoutMs: 1000, fetch: async (url, init) => {
    requests++
    assert.equal(String(url), `${identity.endpoint}/responses`)
    const body = JSON.parse(String(init?.body))
    assert.equal(body.instructions, "program")
    assert.equal(body.messages, undefined)
    assert.equal(body.previous_response_id, undefined)
    assert.equal(body.store, false)
    return new globalThis.Response(JSON.stringify({ status: "failed", error: { code: "server_error" } }), { headers: { "content-type": "application/json" } })
  } })
  await assert.rejects(model.generate(context), /Responses error: server_error/)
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
  const model = new ResponsesModel({ provider: "openrouter", maxRequestBytes: 8 * 1024 * 1024, key: "fixture", model: "fixture", maxOutput: 8, maxAttempts: 3, timeoutMs: 1_000, fetch })
  const ask = (id: string): Context => ({ request: id, system: "S", messages: [{ role: "user", content: [{ kind: "text", text: id }] }], tools: [], addresses: [] })
  const generation = await model.generate(ask("policy"))
  assert.deepEqual(generation.items, [{ kind: "text", text: "went on" }], "the road's transient is retried and the generation goes on")
  assert.equal(attempts.get("policy"), 2)
  await assert.rejects(model.generate(ask("key")), /invalid api key|403/, "a denial of the request itself is not a transient")
  assert.equal(attempts.get("key"), 1, "no retry on a denial that names the key")
})
