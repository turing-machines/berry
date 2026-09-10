import assert from "node:assert/strict"
import { blockOpening, BLOCK_CLOSING } from "../model.ts"
import { blockPayload } from "../scripts/eval-value.ts"
import test from "node:test"
import { responsesInput } from "../adapters/responses-codec.ts"
import { ResponsesModel } from "../adapters/responses-model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { encodeJson } from "../utils/json.ts"
import { inputContent } from "../server/input.ts"

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)
const processorOptions = Object.freeze({ resultBytes: 1_000_000 })
const argument = (memory: Memory) => memory.append(encodeJson({}), [])
const descriptor = (memory: Memory, name: string, system: string, tools: readonly ReturnType<Memory["append"]>[] = []) => {
  const text = memory.append(new TextEncoder().encode(system), [])
  const edges = edgeSet([text, ...tools])
  return memory.append(contextDescriptorData(
    { name, description: name, parameters: { type: "object" } },
    edges.findIndex((edge) => edge.equals(text)),
  ), edges)
}

test("Processor records binary data as a leaf and projects its use-site media type", () => {
  const memory = volatileMemory()
  const target = descriptor(memory, "root", "SYSTEM")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(target, argument(memory))
  const input = processor.input(origin, [
    { kind: "text", text: "inspect" },
    { kind: "data", data: bytes(0, 1, 2, 255), mediaType: "image/png" },
  ])
  const inputEvent = readEvent(memory, input)
  assert.equal(inputEvent.kind, "input")
  const recorded = inputEvent.kind === "input" ? inputEvent.content[1] : undefined
  assert.equal(recorded?.kind, "data")
  assert.ok(recorded?.kind === "data")
  assert.deepEqual(memory.get(recorded.address)?.data(), bytes(0, 1, 2, 255))
  assert.deepEqual(memory.get(recorded.address)?.edges, [])

  const projected = processor.compile(input).messages[1]
  assert.equal(projected?.role, "user")
  const data = projected?.role === "user" ? projected.content[1] : undefined
  assert.deepEqual(data, { kind: "data", address: recorded.address.toString(), data: bytes(0, 1, 2, 255), mediaType: "image/png" })
  assert.throws(() => processor.input(input, [{ kind: "data", data: bytes(1), mediaType: "Image/PNG" }]), /invalid media type/)
})

test("Processor stores binary model output in the same algebra", () => {
  const memory = volatileMemory()
  const target = descriptor(memory, "root", "SYSTEM")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(target, argument(memory))
  const output = processor.step(processor.state(origin), {
    items: [{ kind: "text", text: "Listen" }, { kind: "data", data: bytes(9, 8, 7), mediaType: "audio/mpeg" }],
    finishReason: "stop",
  })
  const event = readEvent(memory, output)
  assert.equal(event.kind, "return")
  const data = event.kind === "return" ? decodeContent(memory.get(event.value)!)[1] : undefined
  assert.ok(data?.kind === "data")
  assert.deepEqual(memory.get(data.address)?.data(), bytes(9, 8, 7))
  assert.ok(!memory.get(output)!.edges.some(edge => edge.equals(data.address)), "media dependencies belong to the content value")
  assert.deepEqual(processor.compile(output).messages.at(-1)?.content, [
    { kind: "text", text: "Listen" },
    { kind: "data", address: data.address.toString(), data: bytes(9, 8, 7), mediaType: "audio/mpeg" },
  ])
  assert.equal(processor.status(output), "terminal")
  const restored = volatileMemory()
  const restoredHead = importBundle(restored, exportBundle(memory, output))
  const restoredEvent = readEvent(restored, restoredHead)
  const restoredData = restoredEvent.kind === "return" ? decodeContent(restored.get(restoredEvent.value)!)[1] : undefined
  assert.ok(restoredData?.kind === "data")
  assert.deepEqual(restored.get(restoredData.address)?.data(), bytes(9, 8, 7))
  const cold = new Processor(restored, processorOptions)
  assert.deepEqual(cold.compile(restoredHead), processor.compile(output))
  assert.deepEqual(cold.compile(cold.input(restoredHead, [{ kind: "text", text: "continue" }])).messages.slice(0, -1), processor.compile(output).messages)
})

test("context completion preserves binary output in its machine event", () => {
  const memory = volatileMemory()
  const childSystem = descriptor(memory, "child", "CHILD")
  const rootSystem = descriptor(memory, "root", "ROOT", [childSystem])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(rootSystem, argument(memory))
  const caller = processor.step(processor.state(origin), {
    items: [{ kind: "call", tool: "child", arguments: {} }],
    finishReason: "tool",
  })
  const waiting = processor.state(caller)
  const frame = waiting.children[0]?.head
  assert.ok(frame !== undefined)
  const child = processor.step(processor.state(frame), { items: [{ kind: "data", data: bytes(4, 5, 6), mediaType: "image/png" }], finishReason: "stop" })
  const selected = processor.select(caller, child)
  const joined = processor.join(selected, child)
  const result = processor.compile(joined).messages.at(-1)
  assert.equal(result?.role, "user")
  assert.ok(result?.role === "user" && "source" in result && result.source === "machine")
  const part = result.content.find(part => part.kind === "data")
  assert.ok(part?.kind === "data")
  assert.deepEqual(part.data, bytes(4, 5, 6))
})

test("OpenAI adapter materializes provider-native multimodal parts", () => {
  const context: Context = {
    request: "request",
    system: "SYSTEM",
    messages: [
      { role: "user", content: [{ kind: "text", text: `Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow.` }] },
      { role: "user", content: [
        { kind: "text", text: "inspect" },
        { kind: "data", address: "1".repeat(64), data: bytes(1, 2), mediaType: "image/png" },
        { kind: "data", address: "2".repeat(64), data: bytes(3, 4), mediaType: "audio/mpeg" },
        { kind: "data", address: "3".repeat(64), data: bytes(5, 6), mediaType: "video/mp4" },
      ] },
    ],
    tools: [],
    addresses: [],
  }
  const projected = responsesInput(context)
  const openai = projected[1] as Readonly<{ content: readonly unknown[] }>
  assert.deepEqual(openai.content[11], {
    type: "input_file",
    file_data: "data:video/mp4;base64,BQY=", filename: `${"3".repeat(64)}.mp4`,
  })

})

test("native tool results retain call provenance and do not reinterpret textual JSON", () => {
  const address = "1".repeat(64)
  const context: Context = {
    request: "frame",
    system: "SYSTEM",
    messages: [
      { role: "user", content: [{ kind: "text", text: "Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow." }] },
      { role: "assistant", content: [], calls: [
        { id: "request:0", tool: "first", args: {} },
        { id: "request:1", tool: "second", args: {} },
      ] },
      { role: "tool", call: "request:1", address: `sha256:${address}`, content: [
        { kind: "data", address, mediaType: "application/json", data: encodeJson({ total: 14, results: [1, 4, 9] }) },
      ] },
      { role: "tool", call: "request:0", address: `sha256:${"2".repeat(64)}`, content: [{ kind: "text", text: "{\"total\":14}" }] },
    ],
    tools: [], addresses: [],
  }
  const wire = responsesInput(context)
  const structured = wire[3]
  const textual = wire[4]
  assert.ok(structured?.type === "function_call_output" && Array.isArray(structured.output))
  assert.ok(textual?.type === "function_call_output" && typeof textual.output === "string")
  assert.equal(structured.call_id, "call_1")
  assert.equal(textual.call_id, "call_0")
  assert.deepEqual(structured.output, [
    { type: "input_text", text: blockOpening(`sha256:${address}`) },
    { type: "input_text", text: blockOpening(`sha256:${address}`) },
    { type: "input_text", text: `data ${address} application/json` },
    { type: "input_text", text: '{"results":[1,4,9],"total":14}' },
    { type: "input_text", text: BLOCK_CLOSING },
    { type: "input_text", text: BLOCK_CLOSING },
  ])
  assert.equal(blockPayload(textual.output), "{\"total\":14}")
})

test("OpenRouter adapter owns its audio and video extensions", async () => {
  let body: Readonly<Record<string, unknown>> | undefined
  const fetch = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    body = JSON.parse(String(init?.body)) as Readonly<Record<string, unknown>>
    return new Response(JSON.stringify({ status: "completed", output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] },
      { type: "image_generation_call", result: "data:image/webp;base64,CQg=" },
    ] }), { headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  const model = new ResponsesModel({ provider: "openrouter", maxRequestBytes: 8 * 1024 * 1024, key: "key", model: "fixture", maxOutput: 8, maxAttempts: 1, timeoutMs: 1000, fetch })
  const generation = await model.generate({
    request: "request",
    system: "SYSTEM",
    messages: [
      { role: "user", content: [{ kind: "text", text: `Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow.` }] },
      { role: "user", content: [
        { kind: "data", address: "3".repeat(64), data: bytes(5, 6), mediaType: "video/mp4" },
        { kind: "data", address: "4".repeat(64), data: bytes(7, 8), mediaType: "audio/x-wav" },
      ] },
    ],
    tools: [],
    addresses: [],
  })
  const messages = body?.["input"] as readonly Readonly<{ content: unknown }>[]
  assert.deepEqual(messages[1]?.content, [
    { type: "input_text", text: blockOpening(`sha256:${"3".repeat(64)}`) },
    { type: "input_text", text: `data ${"3".repeat(64)} video/mp4` },
    { type: "input_video", video_url: "data:video/mp4;base64,BQY=" },
    { type: "input_text", text: BLOCK_CLOSING },
    { type: "input_text", text: blockOpening(`sha256:${"4".repeat(64)}`) },
    { type: "input_text", text: `data ${"4".repeat(64)} audio/x-wav` },
    { type: "input_audio", input_audio: { data: "Bwg=", format: "wav" } },
    { type: "input_text", text: BLOCK_CLOSING },
  ])
  assert.deepEqual({ items: generation.items, finishReason: generation.finishReason }, {
    items: [{ kind: "text", text: "done" }, { kind: "data", data: bytes(9, 8), mediaType: "image/webp" }],
    finishReason: "stop",
  })
})

test("OpenRouter retries its transient no-endpoints routing failure", async () => {
  let requests = 0
  const fetch = (async (): Promise<Response> => {
    requests += 1
    if (requests === 1) return new Response(JSON.stringify({ error: { message: "No endpoints found for fixture." } }), { status: 404, headers: { "content-type": "application/json" } })
    return new Response(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "recovered" }] }] }), { headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  const model = new ResponsesModel({ provider: "openrouter", maxRequestBytes: 8 * 1024 * 1024, key: "key", model: "fixture", maxOutput: 8, maxAttempts: 2, timeoutMs: 1000, patienceMs: 10_000, fetch })

  const generation = await model.generate({
    request: "request",
    system: "SYSTEM",
    messages: [{ role: "user", content: [{ kind: "text", text: `Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow.` }] }],
    tools: [],
    addresses: [],
  })

  assert.equal(requests, 2)
  assert.deepEqual(generation.items, [{ kind: "text", text: "recovered" }])
  assert.equal(generation.finishReason, "stop")
})

test("server boundary decodes attachment base64 only at ingress", () => {
  assert.deepEqual(inputContent([
    { kind: "text", text: "inspect" },
    { kind: "data", data: "AAEC/w==", mediaType: "image/png" },
  ]), [
    { kind: "text", text: "inspect" },
    { kind: "data", data: bytes(0, 1, 2, 255), mediaType: "image/png" },
  ])
  assert.throws(() => inputContent([{ kind: "data", data: "A", mediaType: "image/png" }]), /canonical base64/)
})
