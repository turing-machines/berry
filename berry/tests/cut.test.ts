import assert from "node:assert/strict"
import test from "node:test"
import { ResponsesModel } from "../adapters/models/responses/responses-model.ts"
import { responsesGeneration, responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"

const options = { resultBytes: 4096 }
const descriptor = (memory: Memory, name: string): Address => {
  const system = memory.append(new TextEncoder().encode(name), [])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, 0), edgeSet([system]))
}
const identity = { provider: "openrouter" as const, model: "fixture", endpoint: "https://openrouter.ai/api/v1" }
const text = (context: Context): string => context.messages.flatMap((message) => message.content).map((part) => part.kind === "text" ? part.text : "").join("\n")

test("an incomplete argument remains inspectable after rejection or a complete sibling, including cold replay", () => {
  for (const sibling of [false, true]) {
    const memory = volatileMemory()
    const processor = new Processor(memory, options)
    const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
    const generation = responsesGeneration(identity, { id: "r", status: "completed", output: [
      ...(sibling ? [{ type: "function_call", call_id: "one", name: "store", arguments: '{"value":1}', status: "completed" }] : []),
      { type: "function_call", call_id: "two", name: "write_file", arguments: '{"text":"unfinished', status: "completed" },
    ] } as never)
    assert.ok(generation.draft !== undefined)
    const captured = jsonObject(decodeJson(generation.draft), "draft")
    assert.equal(captured["incomplete"], true)
    assert.deepEqual(captured["calls"], [{ tool: "write_file", text: '{"text":"unfinished', keptBytes: 19, totalBytes: 19 }])
    let head = processor.step(processor.state(origin), generation)
    const event = readEvent(memory, head)
    if (sibling) {
      assert.ok(event.kind === "output" && event.draft !== undefined)
      assert.deepEqual(memory.get(event.draft)!.data(), generation.draft)
      const pending = processor.state(head)
      assert.equal(pending.tools.length, 1)
      const call = pending.tools[0]!
      head = processor.result(head, call.request, call.slot, appendValue(memory, { ok: true }))
      const context = processor.compile(head)
      assert.ok(context.addresses.includes(event.draft.toString()))
      assert.match(text(context), /Incomplete argument bytes stand at sha256:/)
      assert.ok(!JSON.stringify(context.messages).includes('"tool":"write_file"'), "no fabricated historical call")
      assert.ok(!JSON.stringify(responsesInput(context, identity)).includes('"name":"write_file"'), "the incomplete native call is never replayed")
    } else {
      assert.ok(event.kind === "rejection" && event.value !== undefined)
      assert.equal(processor.state(head).tools.length, 0)
    }
    const restored = volatileMemory()
    const replay = importBundle(restored, exportBundle(memory, head))
    assert.deepEqual(new Processor(restored, options).compile(replay), processor.compile(head))
  }
})

test("draft capture has one byte bound including escaping, with an exact Unicode prefix and explicit coverage", () => {
  const argument = '{"text":"' + '漢😀\\"'.repeat(100_000)
  const generation = responsesGeneration(identity, { status: "completed", output: [
    { type: "function_call", call_id: "one", name: "write_file", arguments: argument, status: "incomplete" },
  ] } as never)
  assert.ok(generation.draft !== undefined && generation.draft.length <= 256 * 1024)
  const value = jsonObject(decodeJson(generation.draft), "draft")
  const calls = value["calls"] as Array<Record<string, unknown>>
  const first = calls[0]!
  assert.equal(first["totalBytes"], Buffer.byteLength(argument))
  assert.equal(first["keptBytes"], Buffer.byteLength(String(first["text"])))
  assert.ok(argument.startsWith(String(first["text"])))
  assert.ok(Number(first["keptBytes"]) < Number(first["totalBytes"]))
  assert.equal(generation.items.length, 0)
})

test("complete calls are made under a cut: the codec keeps the calls that arrived whole, drops the one in flight and names it", () => {
  const cut = { id: "r", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [
    { id: "fc_1", call_id: "one", type: "function_call", name: "store", arguments: '{"value":1}', status: "completed" },
    { id: "fc_2", call_id: "two", type: "function_call", name: "write_file", arguments: '{"path":"x","text":"partial', status: "incomplete" },
  ] }
  const generation = responsesGeneration(identity, cut as never)
  assert.equal(generation.finishReason, "tool", "a complete call is an act")
  assert.deepEqual(generation.items, [{ kind: "call", tool: "store", arguments: { value: 1 } }])
  assert.equal(generation.limit, "the output limit cut this generation after 1 complete call, which is made; the call to write_file at 27 characters of its argument was not executed; its received argument text is retained as a bounded draft; reuse the retained draft where useful and make the next call shorter with the tools this frame holds")
  const whole = responsesGeneration(identity, { id: "r", status: "completed", output: [{ id: "fc_1", call_id: "one", type: "function_call", name: "store", arguments: '{"value":1}', status: "completed" }] } as never)
  assert.equal(whole.limit, undefined, "a whole generation names no cut")
})

test("the output event carries the cut, and the window states it after the receipts of the calls that were made", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const limit = "the output limit cut this generation after 1 complete call, which is made; the call to write_file at 27 characters of its argument was not executed; its received argument text is retained as a bounded draft; reuse the retained draft where useful and make the next call shorter with the tools this frame holds"
  const head = processor.step(processor.state(origin), { items: [{ kind: "call", tool: "store", arguments: { value: 1 } }], finishReason: "tool", limit })
  const output = readEvent(memory, head)
  assert.ok(output.kind === "output" && output.limit === limit, "the record keeps the cut on the output event")
  const pending = processor.state(head)
  assert.equal(pending.status, "waiting", "the complete call runs")
  const landed = pending.status === "waiting" ? processor.result(head, pending.tools[0]!.request, pending.tools[0]!.slot, appendValue(memory, { ok: true })) : head
  const messages = processor.compile(landed).messages
  const receipt = messages.findIndex((message) => message.role === "tool")
  const note = messages.findIndex((message) => message.role === "user" && "source" in message && message.content.some((part) => part.kind === "text" && part.text.startsWith("This generation was cut: ")))
  assert.ok(receipt >= 0 && note > receipt, "the cut is stated after the receipt, never between a call and its result")
})

test("the cut rests: the words a limit cut stand as data the rejection names, visible for a load, and usage rides the rejection", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const head = processor.step(processor.state(origin), { items: [{ kind: "text", text: "half of an answer" }], finishReason: "limit", usage: { input: 10, output: 5, reasoning: 4 } })
  const rejection = readEvent(memory, head)
  assert.ok(rejection.kind === "rejection")
  assert.ok(rejection.value !== undefined && new TextDecoder().decode(memory.get(rejection.value)!.data()).includes("half of an answer"), "the words stand as a Block")
  assert.deepEqual(rejection.usage, { input: 10, output: 5, reasoning: 4 }, "the usage rides the rejection, hidden reasoning counted")
  const context = processor.compile(head)
  assert.match(text(context), /The words of the rejected generation stand at sha256:[0-9a-f]{12,64} as data, not as a decision: load reads them\./)
  assert.ok(context.addresses.includes(rejection.value.toString()), "the Block is visible: the rejection names it as data")
  const empty = processor.step(processor.state(origin), { items: [], finishReason: "limit" })
  const bare = readEvent(memory, empty)
  assert.ok(bare.kind === "rejection" && bare.value === undefined, "nothing streamed, nothing rests")
})

test("the generation wall keeps the items that completed before it: a call done before the cut is made, the one in flight is lost", async () => {
  const frame = (event: Record<string, unknown>): string => `event: ${String(event["type"])}\ndata: ${JSON.stringify(event)}\n\n`
  const created = frame({ type: "response.created", sequence_number: 0, response: { id: "resp_1", object: "response", status: "in_progress", output: [] } })
  const call = { id: "fc_1", call_id: "one", type: "function_call", name: "store", arguments: '{"value":1}', status: "completed" }
  const encoder = new TextEncoder()
  let sent = 0
  let closed = false
  const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1
      const event = sent === 1
        ? created + frame({ type: "response.output_item.added", output_index: 0, sequence_number: 1, item: call }) + frame({ type: "response.output_item.done", output_index: 0, sequence_number: 2, item: call }) + frame({ type: "response.output_item.added", output_index: 1, sequence_number: 3, item: { id: "fc_2", call_id: "two", type: "function_call", name: "write_file", arguments: "", status: "in_progress" } })
        : frame({ type: "response.function_call_arguments.delta", output_index: 1, item_id: "fc_2", sequence_number: sent + 3, delta: "words " })
      return new Promise((resolve) => setTimeout(() => { if (!closed) controller.enqueue(encoder.encode(event)); resolve() }, 5))
    },
    cancel() { closed = true },
  }), { headers: { "content-type": "text/event-stream" } })
  const context: Context = { request: "r", system: "S", messages: [{ role: "user", content: [{ kind: "text", text: "hi" }] }], tools: [], addresses: [] }
  const generation = await new ResponsesModel({ provider: "openrouter", key: "fixture", model: "fixture-model", maxOutput: 4096, maxRequestBytes: 100_000, maxAttempts: 1, timeoutMs: 1000, fetch }).generate(context, undefined, { reasoningWallMs: 10_000, generationWallMs: 120 })
  assert.equal(generation.finishReason, "tool")
  assert.deepEqual(generation.items, [{ kind: "call", tool: "store", arguments: { value: 1 } }], "the completed call rides")
  assert.match(generation.limit ?? "", /^the clock's reserve cut this generation whole, hidden reasoning, words and arguments alike, so the return still fits before the deadline after 1 complete call, which is made; the call to write_file at \d+ characters of its argument was not executed; its received argument text is retained as a bounded draft; reuse the retained draft where useful and make the next call shorter with the tools this frame holds$/)
})

test("the cut names its channel: a cut that reached nothing visible was hidden reasoning to the limit, a cut after words names the reasoning and the road of parts", () => {
  const reasoning = { id: "rs_1", type: "reasoning", summary: [] }
  const spiral = responsesGeneration(identity, { id: "r", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [reasoning], usage: { input_tokens: 100, output_tokens: 32768, total_tokens: 32868, output_tokens_details: { reasoning_tokens: 32768 } } } as never)
  assert.equal(spiral.finishReason, "limit")
  assert.deepEqual(spiral.items, [])
  assert.equal(spiral.limit, "the output limit cut this generation, all of it hidden reasoning (32768 tokens), nothing visible said: decide in a few sentences, then act, the call or the words")
  const words = responsesGeneration(identity, { id: "r", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [reasoning, { id: "m", type: "message", role: "assistant", status: "incomplete", content: [{ type: "output_text", text: "half" }] }], usage: { input_tokens: 100, output_tokens: 32768, total_tokens: 32868, output_tokens_details: { reasoning_tokens: 30000 } } } as never)
  assert.deepEqual(words.items, [{ kind: "text", text: "half" }])
  assert.equal(words.limit, "the output limit cut this generation after 30000 tokens of hidden reasoning; say less, or write the content in parts")
  const bare = responsesGeneration(identity, { id: "r", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [reasoning] } as never)
  assert.equal(bare.limit, "the output limit cut this generation, all of it hidden reasoning, nothing visible said: decide in a few sentences, then act, the call or the words", "without a count the channel is still named")
})
