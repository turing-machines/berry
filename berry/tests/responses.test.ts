import assert from "node:assert/strict"
import test from "node:test"
import type { Response } from "openai/resources/responses/responses"
import { responsesGeneration, responsesInput } from "../adapters/responses-codec.ts"
import { ResponsesModel } from "../adapters/responses-model.ts"
import type { Context } from "../model.ts"

const identity = { provider: "openrouter" as const, model: "fixture", endpoint: "https://provider.invalid/v1" }
const message = { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "partial" }] }
const call = { type: "function_call", call_id: "native", status: "completed", name: "store", arguments: '{"value":1}' }
const response = (value: unknown) => responsesGeneration(identity, value as Response)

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
    { status: "completed", output: [{ ...call, status: "incomplete" }] },
    { status: "completed", output: [call, call] },
    { status: "completed", output: [{ type: "unknown_action" }] },
  ]) assert.throws(() => response(value))
  assert.deepEqual(response({ status: "completed", output: [{ ...message, content: [{ type: "refusal", refusal: "Cannot do that." }] }] }).items, [{ kind: "text", text: "Cannot do that." }])
  const cut = response({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message, call] })
  assert.equal(cut.finishReason, "limit")
  assert.deepEqual(cut.items, [], "a batch the limit interrupted executes nothing: it is a limited generation that carries why")
  assert.match(cut.limit ?? "", /interrupted a tool call/)
  const torn = response({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message, { ...call, status: "in_progress", arguments: '{"value":"abc' }] })
  assert.equal(torn.finishReason, "limit")
  assert.deepEqual(torn.items, [], "the cut call's argument text is never read, whatever status the provider gives the cut item")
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
  assert.deepEqual((seeing[0].content as { type: string }[]).map(part => part.type), ["input_text", "input_text", "input_image"])
  const blind = responsesInput(context, { ...identity, vision: false })
  assert.ok(blind[0]?.type === "message" && Array.isArray(blind[0].content))
  assert.deepEqual(blind[0].content, [
    { type: "input_text", text: "what is this" },
    { type: "input_text", text: "data picture image/png (3 bytes; this model takes no image input, so the bytes are not shown)" },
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
    { type: "input_text", text: '{"address":"sha256:result"}' },
    { type: "input_text", text: "data image image/png" },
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
