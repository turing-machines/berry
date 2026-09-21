import assert from "node:assert/strict"
import test from "node:test"
import { OpenRouterModel } from "../adapters/models/openrouter/openrouter-model.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { encodeJson } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { ModelUnavailable, addressLabel, type Context } from "../model.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import { responsesGeneration, responsesInput } from "../adapters/models/responses/responses-codec.ts"

/** An exhausted transient retry is the stable "unavailable"; the raw transport cause names what happened. */
const unavailable = (cause: RegExp) => (error: unknown) => error instanceof ModelUnavailable && cause.test(String((error.cause as Error).message))

const options = { resultBytes: 4096 }

test("accepted source-label cleanup preserves reasoning and native calls through Bundle replay", () => {
  const identity = { provider: "openrouter" as const, model: "thinking-model", endpoint: "https://provider.invalid/v1" }
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const referenceText = `sha256:${processor.compile(origin).addresses[0]!}`
  const label = `sha256:${"f".repeat(12)}`
  for (const wrapped of [`[${label}]\n\nChecking ${referenceText}`, `[address=${label}]\n\nChecking ${referenceText}`, `<block address="${label}">\n\nChecking ${referenceText}</block>`]) {
    const reasoning = { type: "reasoning", id: "rs_fixture", encrypted_content: "opaque-signed-reasoning", summary: [] }
    const native = { type: "function_call", id: "fc_fixture", call_id: "native_call", name: "store", arguments: JSON.stringify({ value: referenceText }) }
    const output = [reasoning, { type: "message", role: "assistant", content: [{ type: "output_text", text: wrapped, annotations: [] }] }, native]
    const generated = responsesGeneration(identity, { status: "completed", output } as never)
    const requested = processor.step(processor.state(origin), generated)
    const pending = processor.state(requested).tools[0]!
    assert.ok(pending)
    const head = processor.result(requested, pending.request, pending.slot, appendValue(memory, { saved: true }))
    const restored = volatileMemory()
    const replayHead = importBundle(restored, exportBundle(memory, head))
    const context = new Processor(restored, options).compile(replayHead)
    const wire = responsesInput(context, identity)
    assert.deepEqual(wire.find(item => item.type === "reasoning"), reasoning)
    assert.deepEqual(wire.find(item => item.type === "function_call"), native)
    assert.equal(wire.find(item => item.type === "function_call_output")?.call_id, "native_call")
    const changed: Context = { ...context, messages: context.messages.map(message => message.role === "assistant" ? { ...message, content: [{ kind: "text", text: "Different content" }] } : message) }
    assert.ok(!responsesInput(changed, identity).some(item => item.type === "reasoning"))
  }
})
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("Responses output items and native batch IDs survive fresh adapter and Bundle restoration", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const reasoning = { type: "reasoning", id: "rs_fixture", summary: [{ type: "summary_text", text: "summary" }], encrypted_content: "opaque-signed-payload" }
  const commentary = { type: "message", id: "msg_fixture", role: "assistant", phase: "commentary", status: "completed", content: [{ type: "output_text", text: "Saving values", annotations: [] }] }
  const calls = [1, 2].map(n => ({ id: `fc_${n}`, call_id: `native_${n}`, type: "function_call", name: "store", arguments: `{ "value": ${n} }`, status: "completed" }))
  const outputItems = [reasoning, commentary, ...calls]
  const requests: Record<string, any>[] = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/responses$/)
    requests.push(parseJson(init!.body as string) as Record<string, any>)
    const first = requests.length === 1
    return new Response(JSON.stringify({ id: "response", status: "completed", output: first ? outputItems : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const modelOptions = { provider: "openrouter" as const, key: "fixture", model: "fixture-model", maxOutput: 4096, maxRequestBytes: 100_000, maxAttempts: 1, timeoutMs: 1000, fetch }
  const generation = await new OpenRouterModel(modelOptions).generate(processor.compile(origin))
  const output = processor.step(processor.state(origin), generation)
  const recorded = readEvent(memory, output)
  assert.ok(recorded.kind === "output" && recorded.continuation !== undefined)
  const stateAddress = recorded.continuation.address
  let head = processor.result(output, output, 1, appendValue(memory, 2))
  head = processor.result(head, output, 0, appendValue(memory, 1))
  head = processor.observation(head, appendValue(memory, { remaining: 10 }))
  const restored = volatileMemory()
  const replayHead = importBundle(restored, exportBundle(memory, head))
  const context = new Processor(restored, options).compile(replayHead)
  assert.deepEqual(context, processor.compile(head))
  assert.ok(restored.get(stateAddress))
  assert.ok(!context.addresses.includes(stateAddress.toString()))
  assert.ok(!JSON.stringify(context.messages.map(message => message.content)).includes("opaque-signed-payload"))
  await new OpenRouterModel(modelOptions).generate(context)
  const request = requests.at(-1)!
  assert.equal(request["store"], false)
  assert.equal(request["truncation"], "disabled")
  assert.equal(request["previous_response_id"], undefined)
  assert.deepEqual(request["include"], ["reasoning.encrypted_content"])
  const wire = request["input"]
  assert.deepEqual(wire[1], reasoning)
  assert.deepEqual(wire[2], { ...commentary, content: [
    { type: "output_text", text: `${addressLabel(reference(recorded.contentAddress!), context.addresses)}\n`, annotations: [] },
    ...commentary.content,
  ] })
  assert.deepEqual(wire.slice(3, 5), calls, "native arguments and IDs remain exact")
  assert.match(wire[5].output, /\[request=/)
  assert.ok(wire[5].output.includes(`"invocation":"${output}:1"`), "metadata follows its own receipt even when results arrive out of slot order")
  assert.deepEqual(wire.filter((item: any) => item.type === "function_call_output").map((item: any) => item.call_id), ["native_2", "native_1"])
  assert.equal(wire.at(-2).type, "function_call_output")
  assert.equal(wire.at(-1).type, "function_call_output", "the observation preserves native tool continuation")
  assert.match(JSON.stringify(wire.at(-1).output), /Machine observation/)
  assert.equal(wire.filter((message: any) => message.role === "user").length, 1)

  for (const changed of [{ model: "another-model" }, { endpoint: "https://another-provider.invalid/v1" }]) {
    await new OpenRouterModel({ ...modelOptions, ...changed }).generate(context)
    const switched = requests.at(-1)!["input"]
    assert.equal(switched.some((item: any) => item.type === "reasoning"), false)
    assert.equal(switched.find((item: any) => item.type === "function_call").call_id, "call_0")
  }
  const transformed: Context = { ...context, messages: context.messages.map(message => message.role !== "assistant" ? message : {
    ...message, calls: message.calls!.map(call => ({ ...call, args: { value: "transformed" } })),
  }) }
  await new OpenRouterModel(modelOptions).generate(transformed)
  assert.equal(requests.at(-1)!["input"].some((item: any) => item.type === "reasoning"), false)

  const without: Context = { ...context, messages: context.messages.map(message => {
    if (message.role !== "assistant") return message
    const { continuation: _continuation, ...visible } = message
    return visible
  }) }
  await new OpenRouterModel(modelOptions).generate(without)
  const bound = Buffer.byteLength(JSON.stringify(requests.at(-1)))
  const count = requests.length
  await assert.rejects(new OpenRouterModel({ ...modelOptions, maxRequestBytes: bound }).generate(context), /request exceeds/)
  assert.equal(requests.length, count, "continuation is counted before dispatch")
})

test("a tool call cut by the output limit is a limited generation whose rejection teaches, never a provider failure", () => {
  const identity = { provider: "openrouter" as const, model: "fixture", endpoint: "https://openrouter.ai/api/v1" }
  const cut = { id: "r", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Writing the file" }] },
    { id: "fc_1", call_id: "native_1", type: "function_call", name: "write_file", arguments: '{"path":"x","text":"partial' },
  ] }
  const generation = responsesGeneration(identity, cut as never)
  assert.deepEqual(generation.items, [{ kind: "text", text: "Writing the file" }], "the words that streamed are kept; the cut call is dropped")
  assert.equal(generation.finishReason, "limit")
  assert.match(generation.limit ?? "", /^the output limit cut this generation; the call to write_file at 27 characters of its argument was not executed; its received argument text is retained as a bounded draft; reuse the retained draft where useful and make the next call shorter with the tools this frame holds$/)
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const head = processor.step(processor.state(origin), generation)
  assert.equal(readEvent(memory, head).kind, "rejection")
  const last = processor.compile(head).messages.at(-1)
  assert.ok(last?.role === "user" && last.content[0]?.kind === "text")
  assert.match(last.content[0].text, /generation rejected: the output limit cut this generation; the call to write_file at 27 characters of its argument was not executed/)
  // the cut rests: the words that streamed stand as data the rejection names
  assert.match(last.content[0].text, /The words of the rejected generation stand at sha256:[0-9a-f]{12,64} as data, not as a decision: load reads them\./)
  const rejection = readEvent(memory, head)
  assert.ok(rejection.kind === "rejection" && rejection.value !== undefined && new TextDecoder().decode(memory.get(rejection.value)!.data()).includes("Writing the file"))
})

test("a route without endpoints is retried with patience measured in time, not attempts", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  let calls = 0
  const fetch: typeof globalThis.fetch = async () => {
    calls += 1
    if (calls <= 2) return new Response(JSON.stringify({ error: { message: "No endpoints found for fixture/model.", code: 404 } }), { status: 404, headers: { "content-type": "application/json" } })
    return new Response(JSON.stringify({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "back" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const base = { provider: "openrouter" as const, key: "fixture", model: "fixture/model", maxOutput: 4096, maxRequestBytes: 100_000, maxAttempts: 5, timeoutMs: 1000, fetch }
  const patient = await new OpenRouterModel({ ...base, patienceMs: 10_000 }).generate(processor.compile(origin))
  assert.equal(calls, 3)
  assert.deepEqual(patient.items, [{ kind: "text", text: "back" }])
  calls = 0
  await assert.rejects(new OpenRouterModel({ ...base, patienceMs: 1 }).generate(processor.compile(origin)), unavailable(/No endpoints found/))
  assert.equal(calls, 1, "the wall bound refuses a second attempt")
  calls = 0
  await assert.rejects(new OpenRouterModel({ ...base, maxAttempts: 2, patienceMs: 10_000 }).generate(processor.compile(origin)), unavailable(/No endpoints found/))
  assert.equal(calls, 2, "the attempt bound holds under an open wall")
})

test("a server error inside a 200 response body is retried like a 5xx", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  let calls = 0
  const fetch: typeof globalThis.fetch = async () => {
    calls += 1
    if (calls === 1) return new Response(JSON.stringify({ id: "response", status: "failed", error: { code: "server_error", message: "Provider returned an empty response" }, output: [] }), { headers: { "content-type": "application/json" } })
    return new Response(JSON.stringify({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "back" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const base = { provider: "openrouter" as const, key: "fixture", model: "fixture/model", maxOutput: 4096, maxRequestBytes: 100_000, maxAttempts: 3, timeoutMs: 1000, patienceMs: 10_000, fetch }
  const generation = await new OpenRouterModel(base).generate(processor.compile(origin))
  assert.equal(calls, 2)
  assert.deepEqual(generation.items, [{ kind: "text", text: "back" }])
  calls = 0
  const invalid: typeof globalThis.fetch = async () => { calls += 1; return new Response(JSON.stringify({ id: "response", status: "failed", error: { code: "invalid_prompt", message: "no" }, output: [] }), { headers: { "content-type": "application/json" } }) }
  await assert.rejects(new OpenRouterModel({ ...base, fetch: invalid }).generate(processor.compile(origin)), /Responses error: invalid_prompt/)
  assert.equal(calls, 1, "a refusal of the prompt is not retried")
})

test("a raw transport failure is retried like the SDK's wrapped one", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  let calls = 0
  const fetch: typeof globalThis.fetch = async () => {
    calls += 1
    if (calls === 1) throw new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) })
    return new Response(JSON.stringify({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "back" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const base = { provider: "openrouter" as const, key: "fixture", model: "fixture/model", maxOutput: 4096, maxRequestBytes: 100_000, maxAttempts: 3, timeoutMs: 1000, patienceMs: 10_000, fetch }
  const generation = await new OpenRouterModel(base).generate(processor.compile(origin))
  assert.equal(calls, 2)
  assert.deepEqual(generation.items, [{ kind: "text", text: "back" }])
  calls = 0
  await assert.rejects(new OpenRouterModel({ ...base, maxAttempts: 1 }).generate(processor.compile(origin)), unavailable(/Connection error|terminated/))
  assert.equal(calls, 1, "one attempt is one attempt: a fixture that fails stays terminal")
})

test("continuations remain in their own computation and never become child results", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const child = descriptor(memory, "child")
  const origin = processor.origin(descriptor(memory, "root", [child]), appendValue(memory, {}))
  const continuation = { data: encodeJson({ opaque: "parent" }), mediaType: "application/octet-stream" }
  let caller = processor.step(processor.state(origin), { ...ScriptedModel.call("child", {}), continuation })
  const pending = processor.state(caller)
  assert.equal(pending.status, "ready")
  const frame = pending.children[0]!.head
  assert.ok(processor.compile(frame).messages.every(message => message.role !== "assistant" || message.continuation === undefined))
  const returned = processor.step(processor.state(frame), { ...ScriptedModel.say("child-result"), continuation: { ...continuation, data: encodeJson({ opaque: "child" }) } })
  const terminal = readEvent(memory, returned)
  assert.ok(terminal.kind === "return" && terminal.continuation !== undefined)
  assert.ok(!memory.get(terminal.value)!.edges.some(edge => edge.equals(terminal.continuation!.address)))
  caller = processor.select(caller, returned)
  caller = processor.join(caller, returned)
  const context = processor.compile(caller)
  const assistants = context.messages.filter(message => message.role === "assistant")
  assert.equal(assistants.length, 1)
  assert.deepEqual(assistants[0]!.continuation?.data, continuation.data)
  assert.ok(!context.addresses.includes(terminal.continuation.address.toString()))
  const tool = context.messages.at(-1)
  assert.ok(tool?.role === "user" && "source" in tool && "call" in tool && tool.source === "machine")
  assert.ok(tool.content[0]?.kind === "text")
  const evidence = JSON.parse(tool.content[0].text)
  assert.equal(evidence.result.content, "child-result")
  assert.ok(tool.address.startsWith(evidence.result.address), "the presentation spells the receipt's address short; the message names it whole")
  assert.equal(evidence.invocation, tool.call)
  assert.equal(evidence.caller, context.request)
  const replay = volatileMemory()
  const replayHead = importBundle(replay, exportBundle(memory, caller))
  assert.deepEqual(new Processor(replay, options).compile(replayHead), context)
})

test("an invalid generation does not replay its unexecuted calls through continuation", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, options)
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const continuation = { data: encodeJson({ opaque: "invalid-call" }), mediaType: "application/octet-stream" }
  for (const generation of [
    { ...ScriptedModel.call("unknown", {}), continuation },
    { ...ScriptedModel.say("done"), continuation: { ...continuation, mediaType: "invalid" } },
  ]) {
    const rejected = processor.step(processor.state(origin), generation)
    assert.equal(readEvent(memory, rejected).kind, "rejection")
    assert.equal(processor.status(rejected), "ready")
    assert.ok(processor.compile(rejected).messages.every(message => message.role !== "assistant"))
  }
})
