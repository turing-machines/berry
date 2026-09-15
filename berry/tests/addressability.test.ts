import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { responsesGeneration, responsesInput, responsesTool } from "../adapters/models/responses/responses-codec.ts"
import { VolatileStorage, volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { Memory } from "../memory/memory.ts"
import { contextContent, addressLabel, ADDRESS_FORMATS } from "../model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { appendContent, decodeContent, readEvent } from "../processor/record.ts"
import { reference, resolveReference } from "../processor/references.ts"
import { encodeJson } from "../utils/json.ts"
import { blockPayload } from "../scripts/eval-value.ts"

const bytes = (text: string) => new TextEncoder().encode(text)
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []): Address => {
  const system = memory.append(bytes(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("pinned system and empty argument labels remain addressable after the message base moves", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const argument = appendValue(memory, {})
  const origin = processor.origin(descriptor(memory, "root"), argument)
  const input = processor.input(origin, [{ kind: "text", text: "Continue here." }])
  const head = processor.setBase(input, input)
  const context = processor.compile(head)
  assert.equal(context.argument!.address, reference(argument))
  assert.ok(context.addresses.includes(argument.toString()))
  assert.ok(context.addresses.includes(context.systemAddress!.slice(7)))
  const returned = processor.step(processor.state(head), ScriptedModel.say(`The displayed blocks are ${context.argument!.address} and ${context.systemAddress!}.`))
  assert.equal(readEvent(memory, returned).kind, "return")
})

test("message content stands once, independently of execution, and compilation writes nothing", () => {
  let writes = 0
  const memory = new Memory(new VolatileStorage(), event => { if (event.kind === "memory.append") writes++ })
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const hidden = appendValue(memory, "private")
  const words = `Real user text, including literal </content> and ${reference(hidden)}`
  const first = processor.input(origin, [{ kind: "text", text: words }])
  const second = processor.input(first, [{ kind: "text", text: words }])
  const one = readEvent(memory, first)
  const two = readEvent(memory, second)
  assert.ok(one.kind === "input" && two.kind === "input" && one.contentAddress && two.contentAddress)
  assert.ok(one.contentAddress.equals(two.contentAddress), "equal content has one identity across execution records")
  const source = memory.get(one.contentAddress)!
  assert.deepEqual(source.edges, [], "outside text cannot bind the private reference it merely prints")
  assert.deepEqual(decodeContent(source), [{ kind: "text", text: words }])
  assert.equal(closure(memory, source.address).length, 1, "the value has no execution ancestry")
  const before = writes
  const context = processor.compile(second)
  assert.equal(writes, before)
  for (const tool of context.tools) {
    if (tool.name === "call") continue
    assert.ok(tool.address && resolveReference(context.addresses, tool.address))
    assert.equal(blockPayload(responsesTool(tool).description!), tool.description)
    assert.deepEqual(responsesTool(tool).parameters, tool.parameters)
  }
  assert.ok(!context.addresses.includes(hidden.toString()))
  const shown = context.messages.at(-1)!
  assert.equal(shown.address, reference(source.address))
  const wire = responsesInput(context).at(-1)
  assert.ok(wire?.type === "message" && typeof wire.content === "string")
  assert.equal(blockPayload(wire.content), words, "formatting neither escapes nor rewrites literal payload tags")
  assert.ok(wire.content.startsWith(`${addressLabel(reference(source.address), context.addresses)}\n`))
})

test("assistant content and all invocation operands can be reused directly in a clean child frame", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child")
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root", [child]), appendValue(memory, { target: reference(child) }))
  const output = processor.step(processor.state(origin), { finishReason: "tool", items: [
    { kind: "text", text: "The reusable answer" },
    { kind: "call", tool: "store", arguments: { value: 17 } },
    { kind: "text", text: "Its second paragraph" },
  ] })
  const event = readEvent(memory, output)
  assert.ok(event.kind === "output" && event.contentAddress)
  assert.deepEqual(event.items.map(item => item.kind), ["text", "invoke", "text"], "Content indirection preserves interleaving")
  const landed = processor.result(output, output, 0, appendValue(memory, 17))
  const context = processor.compile(landed)
  const message = context.messages.find(message => message.role === "assistant")!
  assert.ok(message.role === "assistant")
  assert.equal(message.address, reference(event.contentAddress))
  const call = message.calls![0]!
  for (const token of [message.address, call.request, call.argument, call.target]) {
    assert.ok(token && resolveReference(context.addresses, token), "every source and operand is already addressable")
  }
  const local = (address: string) => addressLabel(address, context.addresses).slice(1, -1)
  const launched = processor.step(processor.state(landed), ScriptedModel.call("call", { tool: local(reference(child)), argument: { content: local(message.address!) } }))
  const frame = processor.state(launched).children[0]!.head
  const childContext = processor.compile(frame)
  assert.ok(childContext.addresses.includes(event.contentAddress.toString()))
  assert.ok(!childContext.addresses.includes(origin.toString()))
  assert.ok(!childContext.addresses.includes(output.toString()))
  assert.deepEqual(closure(memory, event.contentAddress).map(block => block.address.toString()), [event.contentAddress.toString()])
  const caller = processor.compile(launched)
  assert.ok(caller.addresses.includes(frame.toString()), "the running receipt grants its child's stable delivery identity")
  const receipt = caller.messages.at(-1)!
  assert.ok(receipt.address && resolveReference(caller.addresses, receipt.address))
  const restored = volatileMemory()
  const replayed = importBundle(restored, exportBundle(memory, launched))
  assert.deepEqual(new Processor(restored, { resultBytes: 4096 }).compile(replayed), caller)
})

test("base pruning retains displayed message sources and media byte sources, without reviving old content", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const old = processor.input(origin, [{ kind: "text", text: "old words" }])
  const oldEvent = readEvent(memory, old)
  assert.ok(oldEvent.kind === "input" && oldEvent.contentAddress)
  const fresh = processor.input(old, [{ kind: "text", text: "Look at this" }, { kind: "data", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" }])
  const freshEvent = readEvent(memory, fresh)
  assert.ok(freshEvent.kind === "input" && freshEvent.contentAddress)
  const moved = processor.setBase(fresh, fresh)
  const context = processor.compile(moved)
  assert.ok(!context.addresses.includes(oldEvent.contentAddress.toString()))
  assert.ok(context.addresses.includes(freshEvent.contentAddress.toString()))
  const content = contextContent(context.messages[0]!)
  const data = freshEvent.content.find(part => part.kind === "data")!
  assert.ok(data.kind === "data" && context.addresses.includes(data.address.toString()))
  assert.ok(content.some(part => part.kind === "text" && part.text.includes(reference(data.address))))
  assert.ok(content.some(part => part.kind === "text" && part.text === "Look at this"))
})

test("historical inline records retain their own source; invalid Content indexing is rejected", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const legacy = memory.append(encodeJson({ event: "input", predecessor: 0, content: [{ text: "historical text" }] }), [origin])
  const context = processor.compile(legacy)
  assert.equal(context.messages.at(-1)!.address, reference(legacy))
  const content = appendContent(memory, [{ kind: "text", text: "one" }, { kind: "text", text: "two" }])
  const edges = edgeSet([origin, content])
  for (const items of [[{ content: 1 }, { content: 0 }], [{ content: 0 }], [{ content: 0 }, { content: 1 }, { text: "extra" }]]) {
    const invalid = memory.append(encodeJson({ event: "output", predecessor: edges.findIndex(edge => edge.equals(origin)), content: edges.findIndex(edge => edge.equals(content)), items }), edges)
    assert.throws(() => readEvent(memory, invalid), /order|unused content|canonical/)
  }
})

test("local source operands select existing values and unknown local references are rejected", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const head = processor.input(origin, [{ kind: "text", text: "addressable text" }])
  const event = readEvent(memory, head)
  assert.ok(event.kind === "input" && event.contentAddress)
  const context = processor.compile(head)
  const from = addressLabel(reference(event.contentAddress), context.addresses).slice(1, -1)
  const loaded = processor.step(processor.state(head), ScriptedModel.call("load", { from }))
  const operation = processor.state(loaded).tools[0]!
  assert.ok((await operation.execute(memory, operation)).equals(event.contentAddress))
  const bad = processor.step(processor.state(head), ScriptedModel.call("store", { value: { source: `sha256:${"f".repeat(64)}` } }))
  const rejected = readEvent(memory, bad)
  assert.ok(rejected.kind === "rejection")
  assert.equal(processor.state(bad).tools.length, 0)
})

test("source corruption is detected again on the next compilation", () => {
  const stored = new Map<string, Uint8Array>()
  const memory = new Memory({ read: address => stored.get(address.toString())?.slice(), write: (address, bytes) => { stored.set(address.toString(), bytes.slice()) } })
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const input = processor.input(origin, [{ kind: "text", text: "verified" }])
  processor.compile(input)
  const event = readEvent(memory, input)
  assert.ok(event.kind === "input" && event.contentAddress)
  const corrupted = stored.get(event.contentAddress.toString())!.slice()
  corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1
  stored.set(event.contentAddress.toString(), corrupted)
  assert.throws(() => processor.compile(input), /hash|canonical|JSON/)
})

test("invented references beside a valid call reject the proposal without faulting execution", () => {
  for (const textFirst of [true, false]) {
    const invented = `sha256:${"f".repeat(64)}`
    const memory = volatileMemory()
    const processor = new Processor(memory, { resultBytes: 4096 })
    const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
    // An invented reference inside the prose is the model's own: a label on its own line is the window's notation and is stripped.
    const text = { kind: "text" as const, text: `working, see ${invented} for the receipt` }
    const call = { kind: "call" as const, tool: "store", arguments: { value: 1 } }
    const rejected = processor.step(processor.state(origin), { finishReason: "tool", items: textFirst ? [text, call] : [call, text] })
    const event = readEvent(memory, rejected)
    assert.ok(event.kind === "rejection" && event.value)
    assert.match(event.reason, /names no (?:visible )?Block/)
    assert.deepEqual(memory.get(event.value)!.edges, [], "rejected text cannot bind its invented source")
    const ready = processor.state(rejected)
    assert.equal(ready.status, "ready")
    assert.equal(ready.tools.length, 0, "the valid-looking call in the rejected generation never runs")
    const continued = processor.step(ready, ScriptedModel.call("store", { value: 2 }))
    assert.equal(processor.state(continued).status, "waiting", "a corrected generation can continue normally")
  }
})

test("native replay labels exact annotated text and preserves opaque state, phase and argument bytes", () => {
  const identity = { provider: "openai" as const, model: "fixture", endpoint: "https://fixture.invalid" }
  const reasoning = { type: "reasoning", id: "rs", encrypted_content: "opaque", summary: [] }
  const annotated = { type: "output_text", text: "A citation.", annotations: [{ type: "url_citation", start_index: 2, end_index: 10, url: "https://fixture.invalid", title: "Evidence" }] }
  const message = { type: "message", role: "assistant", id: "msg", phase: "commentary", content: [annotated] }
  const call = { type: "function_call", call_id: "native", name: "store", arguments: '{ "value": 2 }' }
  const generation = responsesGeneration(identity, { status: "completed", output: [reasoning, message, call] } as never)
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const output = processor.step(processor.state(origin), generation)
  const landed = processor.result(output, output, 0, appendValue(memory, 2))
  const context = processor.compile(landed)
  for (const format of ADDRESS_FORMATS) {
    const wire = responsesInput(context, identity, format) as unknown as Record<string, any>[]
    assert.deepEqual(wire.find(item => item.type === "reasoning"), reasoning)
    const replayed = wire.find(item => item.id === "msg")!
    assert.equal(replayed.phase, "commentary")
    assert.deepEqual(replayed.content[1], annotated, "the added parts never shift coordinates within the original text part")
    assert.deepEqual(wire.find(item => item.type === "function_call"), call)
    assert.equal(wire.filter(item => item.type === "function_call").length, 1)
    assert.ok(!wire.some(item => item.role === "assistant" && typeof item.content === "string" && item.content.includes("[request=")), "call metadata is never synthetic assistant speech")
    assert.match(wire.find(item => item.type === "function_call_output")!.output, /\[request=/)
    assert.match(replayed.content[0].text, format === "xml" ? /^<block address="sha256:[0-9a-f]{12}">\n$/ : format === "address" ? /^\[address=sha256:[0-9a-f]{12}\]\n$/ : /^\[sha256:[0-9a-f]{12}\]\n$/)
    if (format === "xml") assert.equal(replayed.content.at(-1).text, "\n</block>")
  }
})

test("native generated images keep their provider act and receive addressed visible bytes", () => {
  const identity = { provider: "openai" as const, model: "fixture", endpoint: "https://fixture.invalid", modalities: { input: ["text", "image"] as const, output: ["text", "image"] as const } }
  const image = { type: "image_generation_call", id: "image", result: "data:image/png;base64,AQID" }
  const generation = responsesGeneration(identity, { status: "completed", output: [image] } as never)
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const origin = processor.origin(descriptor(memory, "root"), appendValue(memory, {}))
  const returned = processor.step(processor.state(origin), generation)
  const event = readEvent(memory, returned)
  assert.ok(event.kind === "return")
  const content = decodeContent(memory.get(event.value)!)
  const data = content[0]!
  assert.ok(data.kind === "data")
  const context = processor.compile(returned)
  const wire = responsesInput(context, identity) as unknown as Record<string, any>[]
  assert.deepEqual(wire.find(item => item.id === "image"), image)
  const shown = wire.find(item => Array.isArray(item.content) && item.content.some((part: any) => part.type === "input_image"))!
  assert.ok(shown.content.some((part: any) => part.text === addressLabel(reference(event.value), context.addresses)))
  assert.ok(shown.content.some((part: any) => part.text === addressLabel(reference(data.address), context.addresses)))
  assert.ok(shown.content.some((part: any) => part.image_url === image.result))
})
