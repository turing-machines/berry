import assert from "node:assert/strict"
import test from "node:test"
import { ResponsesModel } from "../adapters/responses-model.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { encodeJson } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Context } from "../processor/model.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"

const options = { resultBytes: 4096 }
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
  const generation = await new ResponsesModel(modelOptions).generate(processor.compile(origin))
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
  await new ResponsesModel(modelOptions).generate(context)
  const request = requests.at(-1)!
  assert.equal(request["store"], false)
  assert.equal(request["truncation"], "disabled")
  assert.equal(request["previous_response_id"], undefined)
  assert.deepEqual(request["include"], ["reasoning.encrypted_content"])
  const wire = request["input"]
  assert.deepEqual(wire.slice(2, 6), outputItems)
  assert.deepEqual(wire.filter((item: any) => item.type === "function_call_output").map((item: any) => item.call_id), ["native_2", "native_1"])
  assert.equal(wire.at(-1).type, "function_call_output")
  assert.equal(wire.filter((message: any) => message.role === "user").length, 1)

  for (const changed of [{ model: "another-model" }, { endpoint: "https://another-provider.invalid/v1" }]) {
    await new ResponsesModel({ ...modelOptions, ...changed }).generate(context)
    const switched = requests.at(-1)!["input"]
    assert.equal(switched.some((item: any) => item.type === "reasoning"), false)
    assert.equal(switched.find((item: any) => item.type === "function_call").call_id, "call_0")
  }
  const transformed: Context = { ...context, messages: context.messages.map(message => message.role !== "assistant" ? message : {
    ...message, calls: message.calls!.map(call => ({ ...call, args: { value: "transformed" } })),
  }) }
  await new ResponsesModel(modelOptions).generate(transformed)
  assert.equal(requests.at(-1)!["input"].some((item: any) => item.type === "reasoning"), false)

  const without: Context = { ...context, messages: context.messages.map(message => {
    if (message.role !== "assistant") return message
    const { continuation: _continuation, ...visible } = message
    return visible
  }) }
  await new ResponsesModel(modelOptions).generate(without)
  const bound = Buffer.byteLength(JSON.stringify(requests.at(-1)))
  const count = requests.length
  await assert.rejects(new ResponsesModel({ ...modelOptions, maxRequestBytes: bound }).generate(context), /request exceeds/)
  assert.equal(requests.length, count, "continuation is counted before dispatch")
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
  assert.ok(tool?.role === "user" && "source" in tool && tool.source === "machine")
  assert.ok(tool.content[0]?.kind === "text")
  const evidence = JSON.parse(tool.content[0].text)
  assert.equal(evidence.result.content, "child-result")
  assert.equal(evidence.result.address, tool.address)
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
