import { systemOf, pinnedArgument, blockPayload } from "../scripts/eval-value.ts"
import { Build } from "../composition/build.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { compileSource } from "../compiler/compile.ts"
import { link as linkGraph } from "../compiler/link.ts"
import type { ContextDescriptorSource } from "../compiler/source-format.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Processor } from "../processor/processor.ts"
import { contextDescriptorData, contextDescriptorAt, readContextDescriptor, routinesOf, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue, type Tool } from "../processor/invocation.ts"
import { reference, parseReference } from "../processor/references.ts"
import { REFERENCE_PATTERN, REFERENCE_PREFIX, SHORT_HEX, shortSpellings, shortened } from "../utils/reference-text.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "../utils/json.ts"
import type { Context, Model } from "../model.ts"
import { appendEvent, contentBlock, decodeContent, invocationAt, readEvent, requestId } from "../processor/record.ts"
import { computationStart } from "../processor/registers.ts"
import { presentedResult, isResultMessage, resultMessages, pendingCalls, whole, spelled, spoken } from "../scripts/eval-value.ts"
import { isObservation } from "../processor/compile.ts"
import { readFileWindow } from "../world/files.ts"

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const processorOptions = Object.freeze({ resultBytes: 1_000_000 })
const argument = (memory: Memory, value: Json = {}): Address => memory.append(encodeJson(value), [])
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })
const definition = (name: string, tools: readonly string[] = []): ContextDescriptorSource => Object.freeze({
  name,
  description: name,
  parameters: schema,
  tools,
  body: name.toUpperCase(),
})

const descriptor = (memory: Memory, name: string, system: string, tools: readonly ReturnType<Memory["append"]>[] = [], systemEdges: readonly Address[] = []) => {
  const text = memory.append(bytes(system), systemEdges)
  const edges = edgeSet([text, ...tools])
  return memory.append(contextDescriptorData(
    { name, description: `${name} context descriptor`, parameters: schema },
    edges.findIndex((edge) => edge.equals(text)),
  ), edges)
}

const linkedDescriptors = (bundle: Uint8Array): readonly (readonly [string, string])[] => {
  const memory = volatileMemory()
  const found = new Map<string, string>()
  const visit = (address: Address): void => {
    const descriptor = readContextDescriptor(memory, address)
    found.set(descriptor.name, address.toString())
    for (const tool of routinesOf(memory, descriptor)) if (!found.has(readContextDescriptor(memory, tool).name)) visit(tool)
  }
  visit(importBundle(memory, bundle))
  return [...found].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
}

const messageText = (message: Parameters<Model["generate"]>[0]["messages"][number] | undefined): string => {
  if (message !== undefined && isResultMessage(message)) {
    const result = presentedResult(message)
    return typeof result.content === "string" ? result.content : JSON.stringify(result.value)
  }
  return message?.content.flatMap((part) => part.kind === "text" ? [part.text] : part.mediaType === "application/json" ? [new TextDecoder().decode(part.data)] : []).join("\n") ?? ""
}
const executeResult = async (processor: Processor, memory: Memory, caller: Address): Promise<Address> => {
  const state = processor.state(caller)
  assert.equal(state.status, "waiting")
  const invocation = state.status === "waiting" ? state.tools[0] : undefined
  assert.ok(invocation !== undefined)
  const value = await invocation.execute(memory, invocation)
  return processor.result(caller, invocation.request, invocation.slot, value)
}

test("Memory is an append-only content-addressed DAG", () => {
  const memory = volatileMemory()
  const leaf = memory.append(bytes("leaf"), [])
  const other = memory.append(bytes("other"), [])
  const root = memory.append(bytes("root"), [leaf, other, leaf])

  assert.equal(memory.append(bytes("root"), [other, leaf]).toString(), root.toString())
  assert.deepEqual(memory.get(root)?.data(), bytes("root"))
  assert.deepEqual(memory.get(root)?.edges.map(String), [leaf, other].sort(Address.compare).map(String))
  assert.equal(root.toString(), new Block(bytes("root"), [other, leaf]).address.toString())
  assert.throws(() => memory.append(bytes("invalid"), [new Block(bytes("absent"), []).address]), /does not stand/)
})

test("canonical JSON has portable ordering and immutable decoded values", () => {
  assert.equal(new TextDecoder().decode(encodeJson({ "\ue000": 1, "😀": 2 })), "{\"😀\":2,\"\":1}")
  const decoded = decodeJson(encodeJson({ nested: [{ value: 1 }] }))
  assert.ok(isJsonObject(decoded))
  const nested = decoded["nested"]
  assert.ok(Array.isArray(nested))
  assert.equal(Object.isFrozen(decoded), true)
  assert.equal(Object.isFrozen(nested), true)
  assert.equal(Object.isFrozen(nested[0]), true)
})

test("Bundle is the canonical byte form of one rooted closure", () => {
  const source = volatileMemory()
  const left = source.append(bytes("left"), [])
  const right = source.append(bytes("right"), [])
  const root = source.append(bytes("root"), [right, left])
  const bundle = exportBundle(source, root)
  const target = volatileMemory()

  assert.equal(importBundle(target, bundle).toString(), root.toString())
  assert.deepEqual(closure(target, root).map((block) => block.address.toString()), closure(source, root).map((block) => block.address.toString()))
  assert.deepEqual(exportBundle(target, root), bundle)
})

test("link resolves a RelocatableGraph and erases symbols", () => {
  const memory = volatileMemory()
  const root = linkGraph(memory, {
    root: "root",
    blocks: new Map([
      ["root", { data: [{ symbol: "child", value: "address" }, { symbol: "child", value: "index" }], edges: ["child"] }],
      ["child", { data: [bytes("value")], edges: [] }],
    ]),
  })
  const block = memory.get(root)
  const child = block?.edges[0]

  assert.ok(block !== undefined && child !== undefined)
  assert.deepEqual(block.data().slice(0, 32), child.bytes())
  assert.equal(new DataView(block.data().buffer).getUint32(32), 0)
  assert.equal(new TextDecoder().decode(memory.get(child)?.data()), "value")
  assert.equal(closure(memory, root).length, 2)
})

test("link preserves operand roles across edge permutations and shared targets", () => {
  const memory = volatileMemory()
  const build = (edges: readonly string[], operands: readonly string[], right = "right"): Address => linkGraph(memory, {
    root: "root",
    blocks: new Map([
      ["root", { data: operands.map((symbol) => ({ symbol, value: "index" as const })), edges }],
      ["left", { data: [bytes("left")], edges: [] }],
      ["right", { data: [bytes(right)], edges: [] }],
    ]),
  })
  const values = (root: Address): readonly string[] => {
    const block = memory.get(root)!
    const indices = new DataView(block.data().buffer)
    return [0, 4].map((offset) => new TextDecoder().decode(memory.get(block.edges[indices.getUint32(offset)]!)!.data()))
  }
  const root = build(["left", "right"], ["left", "right"])
  const reordered = build(["right", "left"], ["left", "right"])
  const swapped = build(["left", "right"], ["right", "left"])

  assert.equal(root.toString(), reordered.toString())
  assert.deepEqual(values(root), ["left", "right"])
  assert.notEqual(root.toString(), swapped.toString())
  assert.deepEqual(memory.get(root)!.edges.map(String), memory.get(swapped)!.edges.map(String))
  assert.deepEqual(values(swapped), ["right", "left"])

  const shared = build(["right", "left"], ["left", "right"], "left")
  const repeated = build(["left"], ["left", "left"])
  assert.equal(shared.toString(), repeated.toString())
  assert.equal(memory.get(shared)!.edges.length, 1)
  assert.deepEqual(values(shared), ["left", "left"])
})

test("the transclusion: {{name}} writes another definition's body whole, outside fences, never itself", () => {
  const memory = volatileMemory()
  const doc = (name: string, body: string): readonly [string, ContextDescriptorSource] => [name, Object.freeze({ name, description: name, parameters: { type: "object" }, tools: Object.freeze([]), body })]
  const source = new Map([doc("main", "head\n{{part}}\n```\n{{part}}\n```\ntail"), doc("part", "one\n{{leaf}}"), doc("leaf", "two")])
  const root = importBundle(memory, exportBundle(memory, linkGraph(memory, compileSource(source, "main"))))
  const text = new TextDecoder().decode(memory.get(readContextDescriptor(memory, root).system)!.data())
  assert.equal(text, "head\none\ntwo\n```\n{{part}}\n```\ntail")
  assert.throws(() => compileSource(new Map([doc("main", "{{main}}")]), "main"), /includes itself/)
  assert.throws(() => compileSource(new Map([doc("main", "{{part}}"), doc("part", "{{main}}")]), "main"), /includes itself/)
  assert.throws(() => compileSource(new Map([doc("main", "{{absent}}")]), "main"), /names no definition/)
})

test("source compilation emits ContextDescriptor closure and erases source syntax", async () => {
  const bundle = ((source) => compileSeed(source, "chat", seedOffer(source)))(readSource(new URL("../seed", import.meta.url).pathname))
  const memory = volatileMemory()
  const root = importBundle(memory, bundle)
  const main = readContextDescriptor(memory, root)
  const tools = routinesOf(memory, main).map((address) => readContextDescriptor(memory, address))
  assert.equal(main.name, "chat", "the chat, the language program's entry point, in seed/chat.md")
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["look", "task"], "reflect is a connected host tool; the reducer, the reflection classifier and other maintenance programs are private; look reads a picture on a row that sees it")
  const task = tools.find(tool => tool.name === "task")!
  const language = routinesOf(memory, task).map((address) => readContextDescriptor(memory, address)).find(tool => tool.name === "language")
  assert.ok(language !== undefined)
  assert.deepEqual(routinesOf(memory, language), [])
  assert.deepEqual(language.parameters["required"], ["task"])
  const languageSystem = memory.get(language.system)
  assert.ok(languageSystem !== undefined)
  assert.match(new TextDecoder().decode(languageSystem.data()), /write_file[\s\S]*build[\s\S]*call/)
  const system = memory.get(main.system)
  assert.ok(system !== undefined)
  const text = new TextDecoder().decode(system.data())
  const named = [...text.matchAll(/sha256:[0-9a-f]{64}/g)].map((match) => match[0])
  assert.equal(named.length, 1, "chat can load the shared UI skill")
  assert.deepEqual(system.edges.map(address => readContextDescriptor(memory, address).name), ["screen-work"])
  assert.deepEqual(routinesOf(memory, readContextDescriptor(memory, system.edges[0]!)), [], "UI teaching grants no work tools")
  assert.deepEqual(memory.get(task.system)!.edges.map(address => readContextDescriptor(memory, address).name).sort(), ["browser-work", "computer-work", "document-work", "mail-work", "messaging-work", "screen-work", "terminal-work"], "the task lists the work skills")
  assert.doesNotMatch(text, /\[\[|\{\{|frontmatter|SKILL\.md|Programs:/)
  assert.doesNotMatch(text, /# computer work|# terminal work/, "the catalogue does not inline instructions")
  assert.match(text, /Work is a task, a session of its own\. For any request requiring an action or\ninformation outside this computation, call `task`/, "the line between an answer and a task is the call's own, transcluded")
  assert.ok(task.on_stop !== undefined)
  assert.ok(closure(memory, root).some(block => contextDescriptorAt(memory, block.address)?.name === "completion"), "the checker belongs to the closure without becoming a model tool")
  const processor = new Processor(memory, processorOptions)
  const supplied = argument(memory)
  const origin = processor.origin(root, supplied)
  const context = processor.compile(origin)
  assert.deepEqual(context.tools.map((tool) => tool.name), ["look", "task", "load", "store", "history", "diff", "referrers", "call"])
  assert.equal(messageText(context.messages[0]), "Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow.", "an empty argument pins nothing and names no address")
  assert.ok(context.addresses.includes(supplied.toString()), "the argument Block stays visible")
  assert.doesNotMatch(context.system, /computer-work/, "chat holds no computer skill")
  assert.match(context.system, /screen-work/, "chat can discover the UI vocabulary")
  const taskAddress = routinesOf(memory, main).find(address => readContextDescriptor(memory, address).name === "task")!
  const working = processor.origin(taskAddress, memory.append(new TextEncoder().encode(JSON.stringify({ request: "create a descriptor" })), []))
  assert.match(processor.compile(working).system, /available skills[\s\S]*computer-work[\s\S]*terminal-work/)
  const caller = processor.step(processor.state(working), ScriptedModel.call("language", { task: "create a descriptor" }))
  const waiting = processor.state(caller)
  const child = waiting.children[0]?.head
  assert.ok(child !== undefined)
  const guide = processor.compile(child).system
  assert.match(guide, /source Block may contain one\s+definition or several/)
  assert.match(guide, /There is no\s+execution-selector field/)
  assert.match(guide, /Classical computer execution remains a world-tool action/)
})

test("[[name]] links a described callable descriptor; unknown, self and fenced references are handled", () => {
  const definition = (name: string, body: string, tools: readonly string[] = []): readonly [string, ContextDescriptorSource] => [name, Object.freeze({ name, description: name, parameters: { type: "object" }, tools: Object.freeze([...tools]), body })]
  const source = new Map([definition("root", "Guides: [[skill]] and again [[skill]].\n```\n[[skill]] inside a fence stays text\n```"), definition("skill", "the skill")])
  const memory = volatileMemory()
  const root = linkGraph(memory, compileSource(source, "root"))
  const system = memory.get(readContextDescriptor(memory, root).system)!
  const text = new TextDecoder().decode(system.data())
  assert.equal(system.edges.length, 1)
  const linked = reference(system.edges[0]!)
  assert.equal(text, `Guides: skill — skill (load: ${linked}) and again skill — skill (load: ${linked}).\n\`\`\`\n[[skill]] inside a fence stays text\n\`\`\``)
  assert.equal(new TextDecoder().decode(memory.get(readContextDescriptor(memory, system.edges[0]!).system)!.data()), "the skill")
  assert.equal(closure(memory, root).length, 4, "the deferred value is callable and readable")
  assert.throws(() => compileSource(new Map([definition("root", "[[missing]]")]), "root"), /root: \[\[missing\]\] names no definition/)
  assert.throws(() => compileSource(new Map([definition("root", "[[root]]")]), "root"), /cannot reference itself/)
  assert.throws(() => compileSource(new Map([definition("root", "plain"), definition("orphan", "x")]), "root"), /unreachable context descriptors: orphan/)
})

test("source tool order has no linked meaning", () => {
  const left = compileSeed(new Map([
    ["root", definition("root", ["a", "b"])],
    ["a", definition("a")],
    ["b", definition("b")],
  ]), "root")
  const right = compileSeed(new Map([
    ["b", definition("b")],
    ["root", definition("root", ["b", "a"])],
    ["a", definition("a")],
  ]), "root")

  assert.deepEqual(left, right)
  assert.deepEqual(linkedDescriptors(left), linkedDescriptors(right))
})

test("Processor lowers a ContextDescriptor tool to canonical invocation and preserves sessid", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const initial = processor.compile(origin)
  assert.ok(initial.tools.some((tool) => tool.name === "child"))
  assert.equal(Object.isFrozen(initial.addresses), true)
  assert.equal(initial.addresses.includes(child.toString()), true, "the tool definition names its source")
  const input = processor.input(origin, [{ kind: "text", text: "run" }])
  let caller = processor.step(processor.state(input), ScriptedModel.call("child", { job: "x" }))
  const waiting = processor.state(caller)
  assert.equal(waiting.status, "ready")
  const frame = waiting.children[0]?.head

  assert.ok(frame !== undefined)
  const redundant = appendEvent(memory, { kind: "selection", predecessor: caller, head: frame })
  assert.throws(() => processor.state(redundant), /selection does not advance/)
  assert.equal(processor.compile(caller).addresses.includes(child.toString()), true, "the invocation metadata names its target")
  const childRegisters = processor.registers(frame)
  const frameEvent = readEvent(memory, frame)
  assert.equal(frameEvent.kind, "frame")
  assert.equal(processor.compile(frame).request, frameEvent.kind === "frame" ? requestId(frameEvent.request, frameEvent.slot) : undefined)
  assert.equal(childRegisters.sessid.toString(), origin.toString())
  assert.equal(computationStart(childRegisters).toString(), frame.toString())
  const childContext = processor.compile(frame)
  assert.equal(systemOf(childContext), "CHILD")
  assert.equal(pinnedArgument(childContext), '{"job":"x"}', "the task stands in its addressed system region")
  const opening = messageText(childContext.messages[0]).match(/^Execute this invocation using your instructions\. The argument stands in your system text; its address is (sha256:[0-9a-f]{12,64})\.$/)
  assert.ok(opening !== null)
  assert.equal(whole(childContext, opening[1]!).toString(), appendValue(memory, { job: "x" }).toString())
  assert.deepEqual(childContext.tools.map((tool) => tool.name), ["load", "store", "history", "diff", "referrers", "call"])

  const returned = processor.step(processor.state(frame), ScriptedModel.say("done"))
  caller = processor.select(caller, returned)
  const joined = processor.join(caller, returned)
  assert.equal(processor.state(joined).status, "ready")
  const context = processor.compile(joined)
  const projected = context.messages.at(-1)
  const returnedEvent = readEvent(memory, returned)
  assert.ok(returnedEvent.kind === "return")
  assert.equal(context.addresses.includes(returnedEvent.predecessor.toString()), returnedEvent.predecessor.equals(frame), "only the stable frame identity is offered, not subsequent private child progress")
  assert.equal(projected?.role, "user")
  assert.equal(projected !== undefined && "address" in projected ? projected.address : undefined, returnedEvent.kind === "return" ? reference(returnedEvent.value) : undefined)
  assert.equal(messageText(projected), "done")
  const request = processor.compile(joined).messages.find((message) => message.role === "assistant" && message.calls !== undefined)
  assert.equal(request?.role === "assistant" ? request.calls?.[0]?.tool : undefined, "child")
})

test("raw call retains its argument identity and projects its exact JSON operands", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const supplied = argument(memory, { query: "value" })
  const root = descriptor(memory, "root", `ROOT ${reference(child)} ${reference(supplied)}`, [], [child, supplied])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const caller = processor.step(processor.state(origin), ScriptedModel.call("call", {
    tool: reference(child),
    argument: reference(supplied),
  }))
  const waiting = processor.state(caller)
  assert.equal(waiting.status, "ready")
  const frame = waiting.children[0]?.head
  assert.ok(frame !== undefined)
  const opened = readEvent(memory, frame)
  assert.equal(opened.kind, "frame")
  const held = opened.kind === "frame" ? invocationAt(memory, opened.request, opened.slot) : undefined
  assert.ok(held?.kind === "invoke")
  assert.ok(held?.kind === "invoke" && held.argument.equals(supplied))
  assert.equal(pinnedArgument(processor.compile(frame)), '{"query":"value"}')
  const replayed = processor.compile(caller)
  const replay = replayed.messages.findLast(message => message.role === "assistant")
  assert.deepEqual(replay?.role === "assistant" ? replay.calls?.[0]?.args : undefined, { tool: spelled(replayed, child), argument: { query: "value" } })
})

test("historical raw arguments retain references when JSON would change bytes or edges", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const edge = memory.append(bytes("carried evidence"), [])
  const values = [
    memory.append(encodeJson({ edge: 0 }), [edge]),
    memory.append(bytes('{ "value": 1 }'), []),
  ]
  for (const supplied of values) {
    const root = descriptor(memory, "root", `ROOT ${reference(child)} ${reference(supplied)}`, [], [child, supplied])
    const processor = new Processor(memory, processorOptions)
    const origin = processor.origin(root, argument(memory))
    const caller = processor.step(processor.state(origin), ScriptedModel.call("call", { tool: reference(child), argument: reference(supplied) }))
    const replayed = processor.compile(caller)
    const replay = replayed.messages.findLast(message => message.role === "assistant")
    assert.deepEqual(replay?.role === "assistant" ? replay.calls?.[0]?.args : undefined, { tool: spelled(replayed, child), argument: spelled(replayed, supplied) })
    assert.equal(replayed.addresses.includes(edge.toString()), false)
  }
})

test("raw descriptor calls reject non-JSON and non-object arguments before opening a frame", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  for (const data of [bytes("raw text"), encodeJson(null), encodeJson("value")]) {
    const supplied = memory.append(data, [])
    const root = descriptor(memory, "root", `ROOT ${reference(child)} ${reference(supplied)}`, [], [child, supplied])
    const processor = new Processor(memory, processorOptions)
    const origin = processor.origin(root, argument(memory))
    const refused = processor.step(processor.state(origin), ScriptedModel.call("call", { tool: reference(child), argument: reference(supplied) }))
    assert.equal(readEvent(memory, refused).kind, "rejection")
    assert.equal(processor.state(refused).children.length, 0)
  }
})

test("large historical operands stay addressable without expanding the call history", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, { resultBytes: 16 })
  const origin = processor.origin(root, argument(memory))
  const value = { text: "memory ".repeat(1000) }
  const head = processor.step(processor.state(origin), ScriptedModel.call("child", value))
  const context = processor.compile(head)
  const call = context.messages.flatMap((message) => message.role === "assistant" ? message.calls ?? [] : [])[0]!
  const argumentAddress = appendValue(memory, value)
  // the fold keeps the name: the call keeps its tool's name and its argument's shape; the long string folds to its
  // head with the whole argument's address
  assert.equal(call.tool, "child")
  assert.match(String((call.args as { text: string }).text), new RegExp(`^(memory ){36}memo\u2026 \\[6744 more characters folded; the whole argument stands at ${spelled(context, argumentAddress)}\\]$`))
  assert.ok(context.addresses.includes(argumentAddress.toString()))
  assert.ok(context.addresses.includes(child.toString()))
  assert.deepEqual(decodeJson(memory.get(argumentAddress)!.data()), value)
  assert.ok(JSON.stringify(call.args).length < 512, "the folded call stays small: one head per long string")
  const requested = context.tools.find((tool) => tool.name === "call")
  assert.deepEqual(requested?.parameters["properties"], { tool: { type: "string", pattern: REFERENCE_PATTERN }, argument: {} })
})

test("a noncallable target rejection does not guess among explicitly addressed tools", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const other = descriptor(memory, "other", "OTHER")
  const data = appendValue(memory, 2)
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, appendValue(memory, { self: reference(child), data: reference(data) }))
  const visible = processor.compile(origin).addresses
  const selector = processor.compile(origin).tools.find((tool) => tool.name === "call")
  assert.deepEqual(selector?.parameters["properties"], { tool: { type: "string", pattern: REFERENCE_PATTERN }, argument: {} })
  const rejected = processor.step(processor.state(origin), ScriptedModel.call("call", { tool: reference(data), argument: {} }))
  const event = readEvent(memory, rejected)
  assert.ok(event.kind === "rejection")
  assert.ok(!event.reason.includes("The only visible callable reference"), "the Processor tool definitions are visible callable sources too")
  assert.ok(!event.reason.includes(reference(other)))
  assert.match(event.reason, /No invocation was recorded/)
  assert.deepEqual(processor.compile(rejected).addresses, visible)
  const resumed = processor.step(processor.state(rejected), ScriptedModel.call("call", { tool: reference(child), argument: {} }))
  const waiting = processor.state(resumed)
  assert.ok(waiting.status === "ready" && waiting.children.length === 1)

  for (const targets of [[], [child, other]]) {
    const start = processor.origin(root, appendValue(memory, { targets: targets.map(reference), data: reference(data) }))
    const call = processor.compile(start).tools.find((tool) => tool.name === "call")
    assert.deepEqual(call?.parameters["properties"], { tool: { type: "string", pattern: REFERENCE_PATTERN }, argument: {} }, "the tool list is fixed at birth: call is declared whatever is visible, its target validated by visibility")
    const head = processor.step(processor.state(start), ScriptedModel.call("call", { tool: reference(data), argument: {} }))
    const rejection = readEvent(memory, head)
    assert.ok(rejection.kind === "rejection")
    assert.ok(!rejection.reason.includes("only visible callable reference"))
    assert.deepEqual(processor.compile(head).addresses, processor.compile(start).addresses)
  }
})

test("loading a graph exposes callable references without promoting data or hidden descendants", async () => {
  const memory = volatileMemory()
  const hidden = descriptor(memory, "hidden", "HIDDEN")
  const child = descriptor(memory, "child", "CHILD", [hidden])
  const data = appendValue(memory, { n: 3 })
  const directory = appendValue(memory, { descriptor: reference(child), data: reference(data) })
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, appendValue(memory, { directory: reference(directory) }))
  assert.equal(processor.compile(origin).tools.some((tool) => tool.name === "call"), true, "the tool list is fixed at birth: the surface does not grow when a callable reference is loaded")
  let head = processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(directory) }))
  head = await executeResult(processor, memory, head)
  const before = exportBundle(memory, head)
  const context = processor.compile(head)
  const selector = context.tools.find((tool) => tool.name === "call")
  assert.deepEqual(selector?.parameters["properties"], { tool: { type: "string", pattern: REFERENCE_PATTERN }, argument: {} })
  assert.ok(context.addresses.includes(data.toString()))
  assert.ok(!context.addresses.includes(hidden.toString()))
  assert.deepEqual(processor.compile(head), context)
  assert.deepEqual(exportBundle(memory, head), before)
  const wire = responsesInput(context).at(-1)
  assert.ok(wire?.type === "function_call_output" && typeof wire.output === "string")
  assert.deepEqual(JSON.parse(blockPayload(wire.output)).result, spoken(context, {
    address: reference(directory), value: { data: reference(data), descriptor: reference(child) },
  }))
  const waiting = processor.state(processor.step(processor.state(head), ScriptedModel.call("call", { tool: reference(child), argument: { n: 3 } })))
  assert.ok(waiting.status === "ready" && waiting.children.length === 1)
})

test("displayed input references grant their actual edges, never unbound literals or hidden edges", () => {
  const memory = volatileMemory()
  const linked = appendValue(memory, "linked evidence")
  const unbound = appendValue(memory, "unbound evidence")
  const hidden = appendValue(memory, "hidden evidence")
  const payload = memory.append(encodeJson({ linked: reference(linked), unbound: reference(unbound) }), edgeSet([linked, hidden]))
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, appendValue(memory, {}))
  for (const mediaType of ["application/json", "text/plain", "application/octet-stream"]) {
    const head = processor.input(origin, [{ kind: "data", address: payload, mediaType }])
    const context = processor.compile(head)
    assert.equal(context.addresses.includes(linked.toString()), mediaType !== "application/octet-stream")
    assert.ok(!context.addresses.includes(unbound.toString()))
    assert.ok(!context.addresses.includes(hidden.toString()))
    const cold = volatileMemory()
    const restored = importBundle(cold, exportBundle(memory, head))
    assert.deepEqual(new Processor(cold, processorOptions).compile(restored), context)
  }
  const head = processor.input(origin, [{ kind: "text", text: `Evidence: ${reference(linked)}` }])
  assert.ok(!processor.compile(head).addresses.includes(linked.toString()), "operator text has no bound edge")
  const content = contentBlock([{ kind: "text", text: `Evidence: ${reference(linked)}` }])
  const addressed = memory.append(content.data(), content.edges)
  const transferred = processor.input(origin, addressed)
  const context = processor.compile(transferred)
  assert.ok(context.addresses.includes(linked.toString()), "addressed input preserves bound evidence")
  assert.ok(!context.addresses.includes(unbound.toString()))
  assert.ok(!context.addresses.includes(hidden.toString()))
  const cold = volatileMemory()
  const restored = importBundle(cold, exportBundle(memory, transferred))
  assert.deepEqual(new Processor(cold, processorOptions).compile(restored), context)
})

test("store observations retain structured values and opaque Blocks retain their byte presentation", async () => {
  const memory = volatileMemory()
  const data = appendValue(memory, "evidence")
  const opaque = memory.append(encodeJson({ edge: 0 }), [data])
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const values: readonly Json[] = [null, false, 14, "14", [1, 4, 9], { results: [1, 4, 9], total: 14, evidence: reference(data) }]
  for (const value of values) {
    const origin = processor.origin(root, appendValue(memory, { evidence: reference(data) }))
    let head = processor.step(processor.state(origin), ScriptedModel.call("store", { value }))
    head = await executeResult(processor, memory, head)
    const shown = processor.compile(head)
    const projected = responsesInput(shown).at(-1)
    assert.ok(projected?.type === "function_call_output" && typeof projected.output === "string")
    const result = JSON.parse(blockPayload(projected.output)).result as { address: string; value: Json }
    const stored = appendValue(memory, value)
    assert.deepEqual(JSON.parse(blockPayload(projected.output)).result, spoken(shown, { address: reference(stored), value }))
    assert.equal(result.address.length, REFERENCE_PREFIX.length + SHORT_HEX, "the window speaks short: the window spells the stored address by its unique short prefix")
    head = processor.step(processor.state(head), ScriptedModel.call("load", { from: result.address }))
    const loading = invocationAt(memory, head, 0)
    assert.ok(loading.kind === "invoke")
    assert.deepEqual(decodeJson(memory.get(loading.argument)!.data()), { from: reference(stored) }, "the record keeps the whole address: the short spelling the model wrote is canonical in the argument Block")
    assert.deepEqual(memory.get(loading.argument)!.edges.map(String), [stored.toString()], "the argument Block carries the whole edge though the window showed it short")
    head = await executeResult(processor, memory, head)
    const loaded = responsesInput(processor.compile(head)).at(-1)
    assert.ok(loaded?.type === "function_call_output" && typeof loaded.output === "string")
    assert.deepEqual(JSON.parse(blockPayload(loaded.output)).result, result)
  }
  const origin = processor.origin(root, appendValue(memory, { source: reference(opaque) }))
  const head = await executeResult(processor, memory, processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(opaque) })))
  const opened = processor.compile(head)
  const projected = responsesInput(opened).at(-1)
  assert.ok(projected?.type === "function_call_output" && typeof projected.output === "string")
  const result = JSON.parse(blockPayload(projected.output)).result
  assert.equal(result.address, spelled(opened, opaque))
  assert.equal(result.value, undefined)
  assert.match(result.content, /^\{"edge":0\}\nedges/)
  assert.ok(result.content.includes(spelled(opened, data)))
})

test("Processor rejects raw text targets and ambiguous ContextDescriptor tool names", () => {
  const memory = volatileMemory()
  const text = memory.append(bytes("TEXT"), [])
  const left = descriptor(memory, "duplicate", "LEFT")
  const right = descriptor(memory, "duplicate", "RIGHT")
  const root = descriptor(memory, "root", "ROOT", [left, right])
  const processor = new Processor(memory, processorOptions)

  assert.throws(() => processor.origin(text, argument(memory)), /JSON|context descriptor/)
  assert.throws(() => processor.compile(processor.origin(root, argument(memory))), /duplicate tool name/)
})

test("load and store invoke the graph values they expose", async () => {
  const memory = volatileMemory()
  const left = memory.append(bytes("left"), [])
  const right = memory.append(bytes("right"), [])
  const root = descriptor(memory, "root", `ROOT ${reference(left)} ${reference(right)}`, [], [left, right])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const value = { left: reference(left), right: reference(right), sequence: [reference(right), reference(left), reference(left)] }
  const data = encodeJson(value)
  const stored = new Block(data, [left, right]).address
  const edges = [left, right].sort(Address.compare)
  const storeArgs = { value }

  let head = processor.step(processor.state(origin), ScriptedModel.call("store", storeArgs))
  const storeInvocation = invocationAt(memory, head, 0)
  assert.equal(storeInvocation.argument.toString(), new Block(encodeJson(storeArgs), edges).address.toString())
  assert.equal(memory.get(stored), undefined)
  const storing = processor.compile(head)
  const storeCall = storing.messages.at(-1)
  assert.deepEqual(storeCall?.role === "assistant" ? storeCall.calls?.[0] : undefined, {
    id: `${head}:0`, tool: "store", args: spoken(storing, storeArgs),
    request: spelled(storing, head), argument: spelled(storing, storeInvocation.argument), target: spelled(storing, storeInvocation.tool),
  })
  head = await executeResult(processor, memory, head)
  assert.deepEqual(memory.get(stored)?.data(), data)
  assert.deepEqual(memory.get(stored)?.edges.map(String), edges.map(String))

  head = processor.step(processor.state(head), ScriptedModel.call("store", { value: { sequence: value.sequence, right: value.right, left: value.left } }))
  head = await executeResult(processor, memory, head)
  const repeated = readEvent(memory, head)
  assert.ok(repeated.kind === "result")
  assert.equal(repeated.value.toString(), stored.toString())

  const loadRequest = processor.step(processor.state(head), ScriptedModel.call("load", { from: reference(stored) }))
  const loadInvocation = invocationAt(memory, loadRequest, 0)
  const loadArgument = new Block(encodeJson({ from: reference(stored) }), [stored]).address
  assert.equal(loadInvocation.argument.toString(), loadArgument.toString())
  const loading = processor.compile(loadRequest)
  const loadCall = loading.messages.at(-1)
  assert.deepEqual(loadCall?.role === "assistant" ? loadCall.calls?.[0] : undefined, {
    id: `${loadRequest}:0`,
    request: spelled(loading, loadRequest), argument: spelled(loading, loadInvocation.argument), target: spelled(loading, loadInvocation.tool),
    tool: "load",
    args: { from: spelled(loading, stored) },
  }, "the whole address the model wrote is canonical in the record above and spelled short in the window")
  head = await executeResult(processor, memory, loadRequest)
  const loaded = processor.compile(head).messages.at(-1)
  assert.equal(loaded?.role === "tool" ? loaded.address : undefined, reference(stored))
})

test("result projection folds every large Block and load reads bounded spans", async () => {
  const memory = volatileMemory()
  const lines = memory.append(bytes("ab\ncd\nef\ngh\nij"), [])
  const root = descriptor(memory, "root", `ROOT ${reference(lines)}`, [], [lines])
  const processor = new Processor(memory, { resultBytes: 4 })
  const origin = processor.origin(root, argument(memory))
  let head = processor.step(processor.state(origin), ScriptedModel.call("store", { value: "abcdefgh" }))
  const stored = new Block(encodeJson("abcdefgh"), []).address
  head = await executeResult(processor, memory, head)
  const folded = messageText(processor.compile(head).messages.at(-1))
  assert.match(folded, /^Partial view of this Block\./)
  assert.match(folded, /1 lines · showing lines 1:1 · line 1 is 10 bytes and is shown to its 4th byte; continue with load \{"from":"sha256:[0-9a-f]{12,64}","start_byte":4,"end_byte":8\}\n"abc$/, "a long line has a byte continuation without requiring a computer")
  assert.ok(processor.compile(head).addresses.includes(stored.toString()))
  const wire = responsesInput(processor.compile(head)).at(-1)
  assert.ok(wire?.type === "function_call_output" && typeof wire.output === "string")
  assert.deepEqual(JSON.parse(blockPayload(wire.output)).result, { address: spelled(processor.compile(head), stored), content: folded })

  head = processor.step(processor.state(head), ScriptedModel.call("load", { from: reference(lines), start_line: 2, end_line: 3 }))
  head = await executeResult(processor, memory, head)
  const paged = processor.compile(head)
  const shown = messageText(paged.messages.at(-1)).match(/^Partial view of this Block\. [^\n]*value (sha256:[0-9a-f]{12,64}) · 5 lines · showing lines 2:2; continue with load \{"from":"(sha256:[0-9a-f]{12,64})","start_line":3,"end_line":4\}\n2\tcd$/)
  assert.ok(shown !== null, "a line window is shown within the byte bound, numbered as cat -n numbers, and states the next range in lines")
  assert.equal(whole(paged, shown[1]!).toString(), lines.toString())
  assert.equal(whole(paged, shown[2]!).toString(), lines.toString())
  const windowed = paged.messages.at(-1)
  assert.equal(windowed?.role === "tool" ? windowed.address : undefined, reference(lines), "a load window never mints a new Block: the result is the source")
  assert.equal(decodeJson(memory.get(stored)!.data()), "abcdefgh")
  const invoked = processor.origin(root, appendValue(memory, { text: "abcdefgh" }))
  assert.equal(pinnedArgument(processor.compile(invoked)), '{"text":"abcdefgh"}', "result preview limits do not truncate a conforming invocation operand")
  assert.equal(processor.compile(invoked).messages.length, 1)
})

test("a load past the end names the source size and no window ever mints a Block", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, { resultBytes: 4 })
  const stored = memory.append(bytes("ab\ncd\nef\ngh"), [])
  const binary = memory.append(new Uint8Array([0xff, 0xfe, 0, 1]), [])
  const origin = processor.origin(root, appendValue(memory, { source: reference(stored), binary: reference(binary) }))
  const blocksBefore = memory.get(stored) !== undefined
  assert.ok(blocksBefore)
  let head = processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(stored), start_line: 2, end_line: 3 }))
  head = await executeResult(processor, memory, head)
  const windowed = processor.compile(head).messages.at(-1)
  assert.equal(windowed?.role === "tool" ? windowed.address : undefined, reference(stored))
  assert.equal(memory.get(new Block(new TextEncoder().encode("cd\nef"), []).address), undefined, "the window is a projection, not a stored slice")
  head = processor.step(processor.state(head), ScriptedModel.call("load", { from: reference(stored), start_line: 40 }))
  await assert.rejects(executeResult(processor, memory, head), /load\.start_line 40 is past the end of sha256:[0-9a-f]{64} \(4 lines\); start_line is a line number, at most 4$/)
  const hex = await executeResult(processor, memory, processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(binary) })))
  assert.match(messageText(processor.compile(hex).messages.at(-1)), /^Partial view of this Block\. [^\n]*4 bytes · showing bytes 0:2 \(0-based, end-exclusive\), hexadecimal; continue with load \{"from":"sha256:[0-9a-f]{12,64}","start_byte":2,"end_byte":4\}\nfffe$/, "binary data has an exact memory-only continuation")
  const refused = processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(binary), start_line: 1 }))
  await assert.rejects(executeResult(processor, memory, refused), /takes no line window: the value is not text \(4 bytes, shown as hexadecimal\)/)
})

test("load byte spans reconstruct long Unicode and binary Blocks exactly without a computer or stored slices", async () => {
  for (const original of [new TextEncoder().encode("prefix漢😀suffix"), new Uint8Array([255, 254, 0, 1, 2, 128, 200, 210, 250])]) {
    const memory = volatileMemory()
    const processor = new Processor(memory, { resultBytes: 4 })
    const address = memory.append(original, [])
    const root = descriptor(memory, "root", "ROOT")
    const origin = processor.origin(root, appendValue(memory, { artifact: reference(address) }))
    let head = origin
    let at = 0
    const parts: Buffer[] = []
    while (at < original.length) {
      head = processor.step(processor.state(head), ScriptedModel.call("load", { from: reference(address), start_byte: at }))
      head = await executeResult(processor, memory, head)
      const context = processor.compile(head)
      const shown = messageText(context.messages.at(-1)).match(/showing bytes (\d+):(\d+) \(0-based, end-exclusive\), (UTF-8|hexadecimal)[^\n]*\n([\s\S]*)$/)
      assert.ok(shown)
      assert.equal(Number(shown[1]), at)
      assert.ok(Number(shown[2]) > at, "every continuation makes progress")
      const part = Buffer.from(shown[4]!, shown[3] === "hexadecimal" ? "hex" : "utf8")
      assert.equal(part.length, Number(shown[2]) - at)
      parts.push(part)
      at = Number(shown[2])
      assert.equal(context.messages.at(-1)!.address, reference(address))
    }
    assert.deepEqual(Buffer.concat(parts), Buffer.from(original))
    for (const bounds of [{ start_line: 1, start_byte: 0 }, { start_byte: original.length + 1 }, { start_byte: 2, end_byte: 2 }]) {
      const invalid = processor.step(processor.state(origin), ScriptedModel.call("load", { from: reference(address), ...bounds }))
      await assert.rejects(executeResult(processor, memory, invalid), /load takes either|load.start_byte|load.end_byte/)
    }
  }
})

test("a generation that carried nothing is a rejection that teaches, not an empty turn", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const head = processor.step(processor.state(origin), { items: [], finishReason: "limit" })
  assert.equal(readEvent(memory, head).kind, "rejection")
  assert.match(messageText(processor.compile(head).messages.at(-1)), /generation rejected: the generation ended before any text or tool call; reply with the next tool call or the answer directly: put the working into words, a store note or one cheap observation and decide from what it shows/)
  const reasoned = processor.step(processor.state(origin), { items: [], finishReason: "stop" })
  assert.equal(readEvent(memory, reasoned).kind, "rejection", "hidden reasoning that ended the generation on an idle line is the same lapse")
  const partial = processor.step(processor.state(origin), { items: [{ kind: "text", text: "half" }], finishReason: "limit" })
  const cut = readEvent(memory, partial)
  assert.ok(cut.kind === "rejection" && cut.reason.startsWith("the output limit cut the words before any tool call"), "the cut words: words the limit cut before any call are not a decision and never enter the window")
})

test("stop hands off visible artifact references and never grants a hidden address", async () => {
  const memory = volatileMemory()
  const source = memory.append(bytes("---\nmodel:\n  class: generation\nname: main\ndescription: descriptor\nparameters: {type: object}\ntools: []\n---\nDESCRIPTOR"), [])
  const build = new Build({ sources: 8, bytes: 10000 })
  const compiler = descriptor(memory, "compiler", `COMPILER ${reference(source)}`, [toolDefinitionAddress(memory, build.definition)], [source])
  const payload = argument(memory, "payload")
  const root = descriptor(memory, "root", `ROOT ${reference(payload)}`, [compiler, toolDefinitionAddress(memory, build.definition)], [payload])
  const processor = new Processor(memory, { ...processorOptions, tools: [build] })
  const hidden = memory.append(bytes("hidden"), [])
  const origin = processor.origin(root, argument(memory))

  const stopped = processor.step(processor.state(origin), ScriptedModel.say(`Unknown ${reference(hidden)}`))
  const ended = readEvent(memory, stopped)
  assert.ok(ended.kind === "rejection" && ended.reason.includes("not visible"))
  assert.ok(!processor.compile(stopped).addresses.includes(hidden.toString()))

  let caller = processor.step(processor.state(origin), ScriptedModel.call("compiler", {}))
  const waiting = processor.state(caller)
  assert.equal(waiting.status, "ready")
  let child = waiting.children[0]?.head
  assert.ok(child !== undefined)

  child = processor.step(processor.state(child), ScriptedModel.call("build", { sources: [reference(source)] }))
  child = await executeResult(processor, memory, child)
  const built = readEvent(memory, child)
  assert.ok(built.kind === "result")
  const builtDescriptor = built.value
  caller = processor.select(caller, child)

  child = processor.step(processor.state(child), ScriptedModel.say(`DESCRIPTOR_BUILT ${reference(builtDescriptor)}`))
  caller = processor.select(caller, child)
  const joined = processor.join(caller, child)
  const context = processor.compile(joined)
  const returnedDescriptor = context.messages.at(-1)
  assert.equal(messageText(returnedDescriptor), `DESCRIPTOR_BUILT ${spelled(context, builtDescriptor)}`)
  const terminal = readEvent(memory, child)
  assert.ok(terminal.kind === "return")
  assert.equal(returnedDescriptor !== undefined && "address" in returnedDescriptor ? returnedDescriptor.address : undefined, reference(terminal.value))
  assert.deepEqual(memory.get(terminal.value)!.edges.map(String), [builtDescriptor.toString()])
  assert.ok(context.addresses.includes(builtDescriptor.toString()))

  const launched = processor.step(processor.state(joined), ScriptedModel.call("call", { tool: reference(builtDescriptor), argument: { payload: reference(payload) } }))
  const running = processor.state(launched)
  assert.equal(running.status, "ready")
  assert.ok(running.children[0] && processor.compile(running.children[0].head).addresses.includes(payload.toString()), "the child's argument carries the exact payload reference")
  assert.match(running.status === "ready" ? messageText(processor.compile(running.children[0]!.head).messages[0]) : "", /^Execute this invocation using your instructions\. The argument stands in your system text/)
})

test("final speech binds only complete visible tokens and preserves them through cold restoration", () => {
  const memory = volatileMemory()
  const known = memory.append(bytes("known"), [])
  const hidden = memory.append(bytes("hidden"), [])
  const root = descriptor(memory, "root", `ROOT ${reference(known)}`, [], [known])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  assert.ok(!processor.compile(origin).tools.some(tool => tool.name === "return"))
  const text = `Report [artifact](${reference(known)}), repeated ${reference(known)}. Longer ${reference(hidden)}0; bare ${hidden}. {not JSON}`
  const head = processor.step(processor.state(origin), ScriptedModel.say(text))
  const terminal = readEvent(memory, head)
  assert.ok(terminal.kind === "return")
  assert.deepEqual(decodeJson(memory.get(terminal.value)!.data()), [{ text }])
  assert.deepEqual(memory.get(terminal.value)!.edges.map(String), [known.toString()])
  const restored = volatileMemory()
  const coldHead = importBundle(restored, exportBundle(memory, head))
  const cold = new Processor(restored, processorOptions)
  assert.deepEqual(cold.compile(coldHead), processor.compile(head))
  assert.equal(restored.get(hidden), undefined)
  const malformed = readEvent(memory, processor.step(processor.state(origin), ScriptedModel.say(`x${reference(known)} ${reference(known)}0 ${reference(known)}_ ${known}`)))
  assert.ok(malformed.kind === "return")
  assert.deepEqual(memory.get(malformed.value)!.edges, [])
  const legacy = readEvent(memory, processor.step(processor.state(origin), ScriptedModel.call("return", { value: reference(known) })))
  assert.ok(legacy.kind === "rejection" && legacy.reason.includes("unknown tool: return"))
})

test("structured values, JSON text and final speech carry the same exact references", async () => {
  const memory = volatileMemory()
  const leaf = appendValue(memory, { id: "C", total: 22 })
  const hidden = appendValue(memory, "hidden")
  const root = descriptor(memory, "root", `ROOT ${reference(leaf)}`, [], [leaf])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const value = { id: "B", total: 24, children: [reference(leaf)] }
  const text = JSON.stringify(value)
  for (const supplied of [value, text, { note: `Child: ${reference(leaf)}` }, { [reference(leaf)]: "source" }]) {
    const head = await executeResult(processor, memory, processor.step(processor.state(origin), ScriptedModel.call("store", { value: supplied })))
    const result = readEvent(memory, head)
    assert.ok(result.kind === "result")
    assert.deepEqual(decodeJson(memory.get(result.value)!.data()), supplied, "reference binding never reparses or rewrites the stored value")
    assert.deepEqual(memory.get(result.value)!.edges.map(String), [leaf.toString()])
  }
  const final = readEvent(memory, processor.step(processor.state(origin), ScriptedModel.say(text)))
  assert.ok(final.kind === "return")
  assert.deepEqual(memory.get(final.value)!.edges.map(String), [leaf.toString()])
  for (const supplied of [`Hidden ${reference(hidden)}`, "sha256:bad"]) {
    for (const generation of [ScriptedModel.say(supplied), ScriptedModel.call("store", { value: supplied })]) {
      const rejected = readEvent(memory, processor.step(processor.state(origin), generation))
      assert.ok(rejected.kind === "rejection")
    }
  }
  assert.ok(!processor.compile(origin).addresses.includes(hidden.toString()))
})

test("a child handoff keeps its own call and message identity beside one-level bounded evidence", () => {
  const memory = volatileMemory()
  const descendant = appendValue(memory, { secret: "DESCENDANT_CONTENT_MUST_NOT_EXPAND" })
  const artifact = appendValue(memory, { id: "B", total: 24, children: [reference(descendant)] })
  const large = appendValue(memory, "LARGE_CONTENT_MUST_NOT_EXPAND".repeat(300))
  const child = descriptor(memory, "child", `CHILD ${reference(artifact)} ${reference(large)}`, [], [artifact, large])
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  let caller = processor.step(processor.state(origin), ScriptedModel.call("child", {}))
  const waiting = processor.state(caller)
  assert.ok(waiting.status === "ready")
  const frame = readEvent(memory, waiting.children[0]!.frame)
  assert.ok(frame.kind === "frame")
  const words = `My child returned 22. My own result is in ${reference(artifact)}. Large evidence: ${reference(large)}.`
  const returned = processor.step(processor.state(waiting.children[0]!.head), ScriptedModel.say(words))
  caller = processor.join(processor.select(caller, returned), returned)
  const before = exportBundle(memory, caller)
  const context = processor.compile(caller)
  const message = resultMessages(context).at(-1)!
  const part = message.content[0]
  assert.ok(part?.kind === "text")
  const evidence = JSON.parse(part.text)
  assert.equal(evidence.invocation, `${frame.request}:0`)
  assert.ok(part.text.indexOf('"result":') < part.text.indexOf('"references":'), "the child's own answer precedes linked evidence")
  assert.equal(evidence.caller, context.request)
  assert.equal(evidence.result.address, spelled(context, parseReference(message.address, "result address")), "the presentation spells the result short; the message names it whole")
  assert.equal(evidence.result.content, shortened(shortSpellings(context.addresses), words), "the child's words remain inside its own result")
  assert.notEqual(evidence.result.address, spelled(context, artifact), "previewing is not implicit return-value selection")
  const preview = evidence.references.find((held: { address: string }) => held.address === spelled(context, artifact))
  assert.equal(preview.contentShown, true)
  assert.deepEqual(preview.value, spoken(context, { id: "B", total: 24, children: [reference(descendant)] }))
  const unshown = evidence.references.find((held: { address: string }) => held.address === spelled(context, large))
  assert.equal(unshown.contentShown, false)
  assert.deepEqual(unshown.load, { from: spelled(context, large) })
  assert.ok(!part.text.includes("DESCENDANT_CONTENT_MUST_NOT_EXPAND"))
  assert.ok(!part.text.includes("LARGE_CONTENT_MUST_NOT_EXPAND"))
  assert.ok(context.addresses.includes(descendant.toString()), "a preview's printed, bound reference can be loaded explicitly")
  assert.deepEqual(exportBundle(memory, caller), before, "presentation writes no Blocks")
  const native = responsesInput(context).at(-1)
  assert.ok(native?.type === "message" && native.role === "user")
  assert.equal(blockPayload(native.content as string), part.text, "the adapter labels Processor's presentation with its declared source")
})

test("small child-result previews share one allowance instead of multiplying it by edge count", () => {
  const memory = volatileMemory()
  const values = ["A", "B", "C", "D"].map(text => appendValue(memory, text.repeat(1400)))
  const child = descriptor(memory, "child", values.map(reference).join(" "), [], values)
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const called = processor.step(processor.state(origin), ScriptedModel.call("child", {}))
  const waiting = processor.state(called)
  assert.ok(waiting.status === "ready")
  const returned = processor.step(processor.state(waiting.children[0]!.head), ScriptedModel.say(values.map(reference).join(" ")))
  const head = processor.join(processor.select(called, returned), returned)
  const context = processor.compile(head)
  const message = resultMessages(context).at(-1)!
  assert.ok(message.content[0]?.kind === "text")
  const evidence = JSON.parse(message.content[0].text)
  const previews = evidence.references as { address: string; bytes: number; contentShown: boolean }[]
  assert.equal(previews.length, 4)
  assert.ok(previews.some(held => held.contentShown))
  assert.ok(previews.some(held => !held.contentShown))
  assert.ok(previews.filter(held => held.contentShown).reduce((sum, held) => sum + held.bytes, 0) <= 4096)
  assert.deepEqual(previews.map(held => held.address), [...values].sort(Address.compare).map(value => spelled(context, value)))
})

test("load and store select one value without unfolding its neighbors", async () => {
  const memory = volatileMemory()
  const hidden = appendValue(memory, "NOT_VISIBLE_THROUGH_AN_UNREAD_NEIGHBOR")
  const descendant = appendValue(memory, { id: "C", total: 22, children: [reference(hidden)] })
  const value = { id: "B", total: 24, children: [reference(descendant)] }
  const artifact = appendValue(memory, value)
  const root = descriptor(memory, "root", `ROOT ${reference(artifact)}`, [], [artifact])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  for (const generation of [ScriptedModel.call("load", { from: reference(artifact) }), ScriptedModel.call("store", { value: reference(artifact) })]) {
    const head = await executeResult(processor, memory, processor.step(processor.state(origin), generation))
    const context = processor.compile(head)
    const part = resultMessages(context).at(-1)!.content[0]
    assert.ok(part?.kind === "text")
    const evidence = JSON.parse(part.text)
    assert.deepEqual(evidence.result, spoken(context, { address: reference(artifact), value }))
    assert.deepEqual(evidence.references, spoken(context, [{ address: reference(descendant), bytes: memory.get(descendant)!.data().length, contentShown: false, load: { from: reference(descendant) } }]), "an unshown neighbor carries its size beside the load road")
    assert.ok(context.addresses.includes(descendant.toString()))
    assert.ok(!context.addresses.includes(hidden.toString()))
    assert.ok(!part.text.includes('"total":22'))
  }
})

test("reading historical Content preserves recorded bindings without applying the current write policy", () => {
  const memory = volatileMemory()
  const bound = appendValue(memory, "bound")
  const unbound = appendValue(memory, "UNBOUND_CONTENT_MUST_NOT_BECOME_VISIBLE")
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  for (const text of [`Bound ${reference(bound)}; unbound ${reference(unbound)}`, reference(unbound), "sha256:bad"]) {
    const edges = text.startsWith("Bound ") ? [bound] : []
    const value = memory.append(encodeJson([{ text }]), edges)
    const head = appendEvent(memory, { kind: "return", predecessor: origin, value })
    const before = exportBundle(memory, head)
    const context = processor.compile(head)
    assert.deepEqual(decodeContent(memory.get(value)!), [{ kind: "text", text }])
    assert.equal(context.addresses.includes(bound.toString()), edges.length === 1)
    assert.ok(!context.addresses.includes(unbound.toString()))
    const restored = volatileMemory()
    assert.equal(importBundle(restored, before).toString(), head.toString())
    assert.equal(restored.get(unbound), undefined)
    assert.deepEqual(new Processor(restored, processorOptions).compile(head), context)
    assert.deepEqual(exportBundle(memory, head), before)
    assert.equal(readEvent(memory, processor.step(processor.state(origin), ScriptedModel.say(text))).kind, "rejection", "new speech still checks visibility and reference spelling")
  }
})

test("a return carries words: an empty stop on an idle line is rejected and never selects the latest store", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  let head = processor.origin(root, argument(memory))
  head = processor.step(processor.state(head), ScriptedModel.call("store", { value: { total: 24 } }))
  head = await executeResult(processor, memory, head)
  const stored = readEvent(memory, head)
  assert.ok(stored.kind === "result")
  const lapsed = processor.step(processor.state(head), { items: [], finishReason: "stop" })
  assert.equal(readEvent(memory, lapsed).kind, "rejection")
  const terminal = readEvent(memory, processor.step(processor.state(lapsed), ScriptedModel.say("done")))
  assert.ok(terminal.kind === "return")
  assert.notEqual(terminal.value.toString(), stored.value.toString())
})

test("terminal content has one authority and rejects a second spelling", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(descriptor(memory, "root", "ROOT"), argument(memory))
  const head = processor.step(processor.state(origin), ScriptedModel.say("answer"))
  const terminal = readEvent(memory, head)
  assert.ok(terminal.kind === "return")
  const block = memory.get(head)!
  const event = decodeJson(block.data())
  assert.ok(isJsonObject(event))
  assert.equal(Object.hasOwn(event, "content"), false)
  assert.deepEqual(decodeContent(memory.get(terminal.value)!), [{ kind: "text", text: "answer" }])
  const ambiguous = memory.append(encodeJson({ ...event, content: [{ text: "another answer" }] }), block.edges)
  assert.throws(() => readEvent(memory, ambiguous), /event is not canonical/)

  const unused = memory.append(bytes("unused"), [])
  assert.throws(() => decodeContent(new Block(encodeJson([{ text: "answer" }]), [unused])), /content is not canonical/)
  const noncanonical = new Block(bytes('[{ "text": "answer" }]'), [])
  assert.throws(() => decodeContent(noncanonical), /JSON is not canonical/)
  assert.ok(processor.registers(head).base.equals(origin))
})

test("stop preserves final text exactly and binds visible references independently of text order", () => {
  const memory = volatileMemory()
  const left = reference(memory.append(bytes("left"), []))
  const right = reference(memory.append(bytes("right"), []))
  const value = { left, right, sequence: [left, left, right] }
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", `ROOT ${reference(child)}`, [], [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, memory.append(encodeJson(value), [parseReference(left, "left"), parseReference(right, "right")]))
  const call = processor.step(processor.state(origin), ScriptedModel.call("call", { tool: reference(child), argument: value }))
  const waiting = processor.state(call)
  const frame = waiting.children[0]?.head
  assert.ok(frame !== undefined)
  const opened = readEvent(memory, frame)
  const invoked = opened.kind === "frame" ? invocationAt(memory, opened.request, opened.slot) : undefined
  assert.ok(invoked !== undefined)
  assert.deepEqual(decodeJson(memory.get(invoked.argument)!.data()), value)
  assert.equal(memory.get(invoked.argument)!.edges.length, 2)
  const returned = processor.step(processor.state(frame), ScriptedModel.say(JSON.stringify({ sequence: value.sequence, right, left })))
  const returnEvent = readEvent(memory, returned)
  assert.ok(returnEvent.kind === "return")
  assert.notEqual(returnEvent.value.toString(), invoked.argument.toString())
  assert.deepEqual(decodeJson(memory.get(returnEvent.value)!.data()), [{ text: JSON.stringify({ sequence: value.sequence, right, left }) }])
  assert.deepEqual(memory.get(returnEvent.value)!.edges.map(String), memory.get(invoked.argument)!.edges.map(String))

  const swappedValue = { left: right, right: left, sequence: [right, left, left] }
  const swapped = readEvent(memory, processor.step(processor.state(frame), ScriptedModel.say(JSON.stringify(swappedValue))))
  assert.ok(swapped.kind === "return")
  assert.notEqual(swapped.value.toString(), returnEvent.value.toString())
  assert.deepEqual(memory.get(swapped.value)!.edges.map(String), memory.get(returnEvent.value)!.edges.map(String))
  assert.deepEqual(decodeJson(memory.get(swapped.value)!.data()), [{ text: JSON.stringify(swappedValue) }])
})

test("reference literals carry edges under any key while bare address strings remain data", () => {
  const memory = volatileMemory()
  const payload = memory.append(bytes("payload"), [])
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", `ROOT ${reference(payload)}`, [child], [payload])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const args = { nested: { source: reference(payload) }, plain: payload.toString(), $literal: reference(payload), extra: true }
  const caller = processor.step(processor.state(origin), ScriptedModel.call("child", args))
  const waiting = processor.state(caller)
  const frame = waiting.children[0]?.head
  assert.ok(frame !== undefined)
  const opened = readEvent(memory, frame)
  const invoked = opened.kind === "frame" ? invocationAt(memory, opened.request, opened.slot) : undefined
  assert.ok(invoked !== undefined)
  const block = memory.get(invoked.argument)
  assert.ok(block !== undefined)
  assert.deepEqual(decodeJson(block.data()), args)
  assert.deepEqual(block.edges.map(String), [payload.toString()])
  assert.ok(processor.compile(frame).addresses.includes(payload.toString()))

  const hidden = memory.append(bytes("hidden"), [])
  const rejected = processor.step(processor.state(origin), ScriptedModel.call("child", { source: reference(hidden) }))
  const event = readEvent(memory, rejected)
  assert.match(event.kind === "rejection" ? event.reason : "", /not visible/)
  const nested = processor.step(processor.state(origin), ScriptedModel.call("child", { source: { $literal: reference(hidden) } }))
  const nestedEvent = readEvent(memory, nested)
  assert.match(nestedEvent.kind === "rejection" ? nestedEvent.reason : "", /not visible/)
  assert.ok(!processor.compile(nested).addresses.includes(hidden.toString()))
})

test("value encoding preserves types, ordinary keys, roles and sequence multiplicity", () => {
  const memory = volatileMemory()
  const target = appendValue(memory, "target")
  const values: Json[] = [null, false, 0, 1, "1", "null", "false", "", [], {}, { $literal: {}, extra: true },
    { $literal: reference(target) },
    { $literal: { $literal: reference(target) } },
    { first: reference(target), sequence: [reference(target), reference(target)] }]
  const addresses = values.map((value) => appendValue(memory, value))
  assert.equal(new Set(addresses.map(String)).size, values.length)
  addresses.forEach((address, index) => {
    const block = memory.get(address)!
    assert.deepEqual(decodeJson(block.data()), values[index])
    assert.equal(block.edges.length, index >= values.length - 3 ? 1 : 0)
  })
  assert.equal(appendValue(memory, reference(target)).toString(), target.toString())
  const root = addresses.at(-1)!
  const restored = volatileMemory()
  assert.equal(importBundle(restored, exportBundle(memory, root)).toString(), root.toString())
  assert.deepEqual(decodeJson(restored.get(root)!.data()), values.at(-1))
})

test("malformed links reject before a value is appended and store cannot acquire uncarried authority", async () => {
  const memory = volatileMemory()
  const target = appendValue(memory, "target")
  for (const value of [
    "sha256:bad", "sha256:" + "A".repeat(64),
    { $literal: "sha256:bad" },
    { sequence: [reference(target), "sha256:bad"] },
  ]) {
    assert.throws(() => appendValue(memory, value), /reference/)
    assert.equal(memory.get(new Block(encodeJson(value), [target]).address), undefined)
    assert.equal(memory.get(new Block(encodeJson(value), []).address), undefined)
  }
  const processor = new Processor(memory, processorOptions)
  const root = descriptor(memory, "root", `ROOT ${reference(target)}`, [], [target])
  const origin = processor.origin(root, argument(memory))
  const request = processor.step(processor.state(origin), ScriptedModel.call("store", { value: reference(target) }))
  const waiting = processor.state(request)
  assert.ok(waiting.status === "waiting")
  const store = waiting.tools[0]!
  assert.equal((await store.execute(memory, store)).toString(), target.toString())
  const uncarried = memory.append(encodeJson({ value: reference(target) }), [])
  assert.throws(() => store.execute(memory, { ...store, argument: uncarried }), /store\.value names sha256:[0-9a-f]{64}, which the argument Block does not carry as an edge/)
  const legacy = memory.append(encodeJson({ data: "00", edges: [] }), [])
  assert.throws(() => store.execute(memory, { ...store, argument: legacy }), /missing argument: value/)
})

test("a child's stop projects its final message with its content address", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  let caller = processor.step(processor.state(origin), ScriptedModel.call("child", {}))
  const waiting = processor.state(caller)
  let head = waiting.children[0]?.head
  assert.ok(head !== undefined)
  head = processor.step(processor.state(head), ScriptedModel.say(JSON.stringify("CHILD_VALUE")))
  caller = processor.select(caller, head)
  caller = processor.join(caller, head)

  const result = processor.compile(caller).messages.at(-1)
  assert.equal(messageText(result), '"CHILD_VALUE"')
  assert.equal(result !== undefined && "address" in result ? decodeJson(memory.get(parseReference(result.address, "result address"))!.data()) instanceof Array : false, true)
})

test("an argument Address transfers one visible graph value into a child", async () => {
  const memory = volatileMemory()
  const payload = memory.append(bytes("payload"), [])
  const artifact = memory.append(bytes("artifact"), [payload])
  const producer = descriptor(memory, "producer", `PRODUCER ${reference(artifact)}`, [], [artifact])
  const consumer = descriptor(memory, "consumer", "CONSUMER")
  const root = descriptor(memory, "root", `ROOT ${reference(consumer)}`, [producer], [consumer])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))

  let caller = processor.step(processor.state(origin), ScriptedModel.call("producer", {}))
  let waiting = processor.state(caller)
  let child = waiting.children[0]?.head
  assert.ok(child !== undefined)
  child = processor.step(processor.state(child), ScriptedModel.say(JSON.stringify(reference(artifact))))
  caller = processor.select(caller, child)
  caller = processor.join(caller, child)
  assert.ok(processor.compile(caller).addresses.includes(artifact.toString()))
  const hidden = memory.append(bytes("hidden"), [])
  const rejected = processor.step(processor.state(caller), ScriptedModel.call("call", {
    tool: reference(consumer),
    argument: reference(hidden),
  }))
  const rejection = readEvent(memory, rejected)
  assert.equal(rejection.kind, "rejection")
  assert.match(rejection.kind === "rejection" ? rejection.reason : "", /call\.argument is not visible/)

  const supplied = appendValue(memory, { artifact: reference(artifact) })
  caller = processor.step(processor.state(rejected), ScriptedModel.call("call", {
    tool: reference(consumer),
    argument: { artifact: reference(artifact) },
  }))
  waiting = processor.state(caller)
  child = waiting.children[0]?.head
  assert.ok(child !== undefined)
  const frame = readEvent(memory, child)
  assert.equal(frame.kind, "frame")
  const call = frame.kind === "frame" ? invocationAt(memory, frame.request, frame.slot) : undefined
  assert.ok(call?.kind === "invoke" && call.argument.equals(supplied))
  assert.ok(frame.kind === "frame" && memory.get(frame.request)?.edges.some((edge) => edge.equals(supplied)))
  const context = processor.compile(child)
  assert.match(messageText(context.messages[0]), new RegExp(`its address is ${spelled(context, supplied)}\\.$`))
  assert.ok(context.addresses.includes(artifact.toString()))

  child = processor.step(processor.state(child), ScriptedModel.call("load", { from: reference(artifact) }))
  child = await executeResult(processor, memory, child)
  assert.match(messageText(processor.compile(child).messages.at(-1)), /artifact/)
  assert.ok(processor.compile(child).addresses.includes(payload.toString()))
  child = processor.step(processor.state(child), ScriptedModel.call("load", { from: reference(payload) }))
  child = await executeResult(processor, memory, child)
  assert.match(messageText(processor.compile(child).messages.at(-1)), /payload/)
})

test("Processor refuses to join a nonterminal child", () => {
  const memory = volatileMemory()
  const grandchild = descriptor(memory, "grandchild", "GRANDCHILD")
  const child = descriptor(memory, "child", "CHILD", [grandchild])
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const caller = processor.step(processor.state(origin), ScriptedModel.call("child", {}))
  const waiting = processor.state(caller)
  const childFrame = waiting.children[0]?.head
  assert.ok(childFrame !== undefined)
  const childWaiting = processor.step(processor.state(childFrame), ScriptedModel.call("grandchild", {}))

  assert.equal(processor.status(childWaiting), "ready")
  const stopped = processor.step(processor.state(childWaiting), { items: [], finishReason: "stop" })
  assert.equal(processor.status(stopped), "waiting")
  assert.throws(() => processor.step(processor.state(stopped), ScriptedModel.say("too early")), /waiting/)
  assert.throws(() => processor.join(caller, childWaiting), /not terminal/)
})

test("Machine resumes after launch and each child arrival", async () => {
  const source = volatileMemory()
  const a = descriptor(source, "a", "A")
  const b = descriptor(source, "b", "B")
  const root = descriptor(source, "root", "ROOT", [a, b])
  const rootModel = { contexts: [] as Context[], generate: async (context: Context) => {
    rootModel.contexts.push(context)
    if (!context.messages.some(message => message.role === "assistant")) return ScriptedModel.bundle({ tool: "a", args: {} }, { tool: "b", args: {} })
    return pendingCalls(context).length > 0 ? { items: [], finishReason: "stop" as const } : ScriptedModel.say("ROOT_DONE")
  } }
  const childA: Model = {
    generate: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return ScriptedModel.say("A_DONE")
    },
  }
  const childB = new ScriptedModel([ScriptedModel.say("B_DONE")])
  const memory = volatileMemory()
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes: processorOptions.resultBytes,
    model: (target) => target.equals(a) ? childA : target.equals(b) ? childB : rootModel,
  })
  const origin = (await machine.start(exportBundle(source, root), argument(memory))).sessid
  await machine.input([{ kind: "text", text: "run" }])
  const result = await machine.run(8)

  assert.equal(result.steps, 6)
  assert.equal(machine.status, "terminal")
  assert.equal(machine.registers.sessid.toString(), origin.toString())
  assert.equal(messageText(machine.compile().messages.at(-1)), "ROOT_DONE")
  const results = resultMessages(machine.compile())
  assert.match(messageText(results[0]), /B_DONE/)
  assert.match(messageText(results[1]), /A_DONE/)
  assert.equal(rootModel.contexts.length, 4)
  assert.deepEqual(rootModel.contexts.map(context => resultMessages(context).length), [0, 0, 1, 2])
  const trace = machine.trace()
  assert.ok(trace.events.some(({ event }) => event.kind === "frame"))
  assert.ok(trace.events.some(({ event }) => event.kind === "selection"))
  assert.ok(trace.events.some(({ event }) => event.kind === "result"))
  assert.equal(new Set(trace.events.map(({ address }) => address.toString())).size, trace.events.length)
})

test("one failed context invocation returns an error without cancelling its siblings", async () => {
  const source = volatileMemory()
  const failing = descriptor(source, "failing", "FAILING")
  const sibling = descriptor(source, "sibling", "SIBLING")
  const root = descriptor(source, "root", "ROOT", [failing, sibling])
  let siblingCompleted = false
  const rootModel = { contexts: [] as Context[], generate: async (context: Context) => {
    rootModel.contexts.push(context)
    if (!context.messages.some(message => message.role === "assistant")) return ScriptedModel.bundle({ tool: "failing", args: {} }, { tool: "sibling", args: {} })
    return pendingCalls(context).length > 0 ? { items: [], finishReason: "stop" as const } : ScriptedModel.say("ROOT_RECOVERED")
  } }
  const failingModel: Model = {
    generate: () => {
      throw new Error("expected child failure")
    },
  }
  const siblingModel: Model = {
    generate: async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
      siblingCompleted = true
      return ScriptedModel.say("SIBLING_DONE")
    },
  }
  const memory = volatileMemory()
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes: processorOptions.resultBytes,
    model: (target) => target.equals(failing) ? failingModel : target.equals(sibling) ? siblingModel : rootModel,
  })
  await machine.start(exportBundle(source, root), argument(memory))

  const result = await machine.run(8)

  assert.equal(result.steps, 6)
  assert.equal(machine.status, "terminal")
  assert.equal(siblingCompleted, true)
  assert.equal(messageText(machine.compile().messages.at(-1)), "ROOT_RECOVERED")
  const returned = resultMessages(rootModel.contexts.at(-1)!)
  assert.equal(returned.length, 2)
  assert.match(messageText(returned[0]), /expected child failure/)
  assert.match(messageText(returned[1]), /SIBLING_DONE/)
})

test("nested ContextDescriptor visibility and scheduling derive only from direct edges", async () => {
  const source = volatileMemory()
  const a = descriptor(source, "a", "A")
  const b = descriptor(source, "b", "B")
  const middle = descriptor(source, "middle", "MIDDLE", [a, b])
  const root = descriptor(source, "root", "ROOT", [middle])
  const selected = new Map<string, number>()
  const model: Model = {
    generate: async (context) => {
      if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
      const results = resultMessages(context).length
      const current = systemOf(context)
      if (current === "A") return ScriptedModel.say("A_DONE")
      if (current === "B") return ScriptedModel.say("B_DONE")
      if (current === "MIDDLE" && results === 0) {
        assert.deepEqual(context.tools.map((tool) => tool.name), ["a", "b", "load", "store", "history", "diff", "referrers", "call"])
        return ScriptedModel.bundle({ tool: "a", args: {} }, { tool: "b", args: {} })
      }
      if (current === "MIDDLE") return ScriptedModel.say("MIDDLE_DONE")
      if (results === 0) return ScriptedModel.call("middle", {})
      return ScriptedModel.say("ROOT_DONE")
    },
  }
  const memory = volatileMemory()
  const machine = new Machine({
    memory,
    heads: new VolatileHead(),
    resultBytes: processorOptions.resultBytes,
    model: (target) => {
      const key = target.toString()
      selected.set(key, (selected.get(key) ?? 0) + 1)
      return model
    },
  })
  await machine.start(exportBundle(source, root), argument(memory))
  const result = await machine.run(12)

  assert.equal(machine.status, "terminal")
  assert.equal(result.steps, 8)
  assert.equal(selected.get(root.toString()), 3)
  assert.equal(selected.get(middle.toString()), 3)
  assert.equal(selected.get(a.toString()), 1)
  assert.equal(selected.get(b.toString()), 1)
})

test("Machine feeds rejected generations and connected-tool failures back to the Model", async () => {
  const source = volatileMemory()
  const memory = volatileMemory()
  const failing: Tool = {
    definition: { name: "failing", description: "fails", parameters: schema },
    execute: () => Promise.reject(new Error("expected domain failure")),
  }
  const root = descriptor(source, "root", "ROOT", [toolDefinitionAddress(source, failing.definition)])
  const model = new ScriptedModel([
    ScriptedModel.call("call", { tool: "not-an-address", argument: "also-not-an-address" }),
    ScriptedModel.call("failing", {}),
    ScriptedModel.say("recovered"),
  ])
  const machine = new Machine({ memory, heads: new VolatileHead(), model: () => model, resultBytes: processorOptions.resultBytes, tools: [failing] })
  await machine.start(exportBundle(source, root), argument(memory))

  const result = await machine.run(6)

  assert.equal(result.steps, 3)
  assert.equal(machine.status, "terminal")
  assert.match(messageText(model.contexts[1]?.messages.findLast(message => message.role === "user" && !isObservation(message))), /generation rejected: call\.tool is not a sha256: reference/)
  assert.match(messageText(model.contexts[2]?.messages.findLast(message => message.role === "tool")), /expected domain failure/)
  assert.deepEqual(machine.trace().events.map(({ event }) => event.kind), ["origin", "observation", "rejection", "observation", "output", "result", "observation", "return"])
})

test("the refusal keeps the words: a rejected generation's text stands as data the rejection names, unresolved", () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(descriptor(memory, "root", "ROOT"), argument(memory))
  const refused = processor.step(processor.state(origin), { items: [{ kind: "text", text: "I decided M -> R; the proof is sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }], finishReason: "stop" })
  const rejection = readEvent(memory, refused)
  assert.ok(rejection.kind === "rejection", "a reference no window shows is refused")
  assert.ok(rejection.value !== undefined, "the words are kept")
  assert.match(new TextDecoder().decode(memory.get(rejection.value!)!.data()), /^I decided M -> R/)
  const words = processor.compile(refused).messages.flatMap((message) => message.content).map((part) => part.kind === "text" ? part.text : "").join("\n")
  assert.match(words, /The words of the rejected generation stand at sha256:[0-9a-f]{12} as data/)
})

test("the loop guard names, never refuses: a call the line's latest results answered three times in a row with one value is made a fourth time, and its receipt carries the count", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const same = appendValue(memory, { answer: "unchanged" })
  const ask = (head: Address, question: string, value: Address): Address => {
    const called = processor.step(processor.state(head), ScriptedModel.call("store", { value: question }))
    const pending = processor.state(called)
    assert.equal(pending.status, "waiting", `${question} runs`)
    return pending.status === "waiting" ? processor.result(called, pending.tools[0]!.request, pending.tools[0]!.slot, value) : called
  }
  let head = origin
  for (let times = 1; times <= 4; times += 1) head = ask(head, "the same question", same)
  const words = processor.compile(head).messages.flatMap((message) => message.content).map((part) => part.kind === "text" ? part.text : "").join("\n")
  assert.match(words, /answered with this same value 4 times in this run/, "the fourth identical call is made and its receipt names the count: equal receipts do not prove the world unchanged")
  assert.equal(readEvent(memory, head).kind, "result")
  const changed = ask(head, "another question", appendValue(memory, { ok: true }))
  const again = ask(changed, "the same question", same)
  assert.doesNotMatch(processor.compile(again).messages.flatMap((message) => message.content).map((part) => part.kind === "text" ? part.text : "").join("\n"), /5 times in a row/, "another call between may have changed the computer: the count starts over")
  let varying = origin
  for (let times = 1; times <= 4; times += 1) varying = ask(varying, "a poll", appendValue(memory, { tick: times }))
  assert.doesNotMatch(processor.compile(varying).messages.flatMap((message) => message.content).map((part) => part.kind === "text" ? part.text : "").join("\n"), /times in a row/, "a call whose value changes is progress, never a repeat")
})

test("the pictures scroll: pictures stand in the window newest first within mediaBytes; an older one is named by reference and size", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, { ...processorOptions, mediaBytes: 250 })
  const origin = processor.origin(root, argument(memory))
  const picture = (fill: number): Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }> => ({ kind: "data", data: new Uint8Array(100).fill(fill), mediaType: "image/png" })
  let head = processor.input(origin, [picture(1)])
  head = processor.input(head, [picture(2)])
  head = processor.input(head, [picture(3)])
  const context = processor.compile(head)
  const parts = context.messages.flatMap((message) => message.content)
  const shown = parts.filter((part) => part.kind === "data")
  const named = parts.filter((part) => part.kind === "text" && part.text.startsWith("[image did not ride this window: image/png, 100 bytes, at sha256:"))
  assert.equal(shown.length, 2, "the two newest pictures are shown within 250 bytes")
  assert.equal(named.length, 1, "the oldest is named by reference and size")
  assert.deepEqual(shown.map((part) => part.kind === "data" ? part.data[0] : -1), [2, 3])
  const oldest = named[0]!.kind === "text" ? named[0]!.text.match(/(sha256:[0-9a-f]{12,64})/)![1]! : ""
  assert.ok(context.addresses.includes(whole(context, oldest).toString()), "a scrolled picture stays visible by reference")
  const wide = new Processor(memory, { ...processorOptions, mediaBytes: 1000 }).compile(head)
  assert.equal(wide.messages.flatMap((message) => message.content).filter((part) => part.kind === "data").length, 2, "the newest two pictures ride whole, whatever the budget above them")
  const narrow = new Processor(memory, { ...processorOptions, mediaBytes: 10 }).compile(head)
  const rode = narrow.messages.flatMap((message) => message.content).filter((part) => part.kind === "data")
  assert.deepEqual(rode.map((part) => part.kind === "data" ? part.data[0] : -1), [3], "the newest always rides whole, whatever the budget")
})

test("a wait is not a loop: a receipt of a process still running is a sample, so observing it again is never the same call answered the same way", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const running = appendValue(memory, { process: "p:0", state: "running", events: [], ms: 1 })
  let head = origin
  for (let times = 1; times <= 4; times += 1) {
    const called = processor.step(processor.state(head), ScriptedModel.call("store", { value: "the same poll" }))
    const pending = processor.state(called)
    assert.equal(pending.status, "waiting", `poll ${times} runs: a running process is not an answer`)
    head = pending.status === "waiting" ? processor.result(called, pending.tools[0]!.request, pending.tools[0]!.slot, running) : called
  }
})

test("the tool list is the surface: a frame holds the record's own tools and exactly the world's tools its descriptor names, nothing unnamed", () => {
  const memory = volatileMemory()
  const bash: Tool = { definition: { name: "bash", description: "the computer", parameters: { type: "object" } }, execute: async (held) => appendValue(held, {}) }
  const lister: Tool = { definition: { name: "read_file", description: "a file", parameters: { type: "object" } }, execute: async (held) => appendValue(held, {}) }
  const processor = new Processor(memory, { ...processorOptions, tools: [bash, lister] })
  const system = memory.append(bytes("SUMMARIZE"), [])
  const summarizer = memory.append(contextDescriptorData({ name: "compact", description: "summarize", parameters: schema }, 0), edgeSet([system]))
  const holding = edgeSet([system, toolDefinitionAddress(memory, bash.definition)])
  const holder = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: schema }, holding.findIndex((edge) => edge.equals(system))), holding)
  const undeclared = descriptor(memory, "bare", "BARE")
  assert.deepEqual(readContextDescriptor(memory, summarizer).tools, [])
  assert.deepEqual(readContextDescriptor(memory, holder).tools.map(String), [toolDefinitionAddress(memory, bash.definition).toString()], "the tool is an edge to its definition")
  assert.deepEqual(routinesOf(memory, readContextDescriptor(memory, holder)), [], "a definition edge is a tool, not a routine")
  assert.deepEqual(processor.compile(processor.origin(summarizer, argument(memory))).tools.map((tool) => tool.name), ["load", "store", "history", "diff", "referrers", "call"], "a descriptor naming no tool holds the record's own alone")
  assert.deepEqual(processor.compile(processor.origin(holder, argument(memory))).tools.map((tool) => tool.name), ["load", "store", "history", "diff", "referrers", "bash", "call"], "a descriptor naming bash holds bash and not read_file")
  assert.deepEqual(processor.compile(processor.origin(undeclared, argument(memory))).tools.map((tool) => tool.name), ["load", "store", "history", "diff", "referrers", "call"], "nothing is granted unnamed")
})

test("an album rides whole: every picture attached in one message reaches the model past the pictures cap and the byte budget", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, { ...processorOptions, mediaBytes: 250 })
  const origin = processor.origin(root, argument(memory))
  const clip = (fill: number): Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }> => ({ kind: "data", data: new Uint8Array(200).fill(fill), mediaType: "video/mp4" })
  let head = processor.input(origin, [clip(1)])
  head = processor.input(head, [{ kind: "text", text: "Here are three clips" }, clip(2), clip(3), clip(4)])
  const parts = processor.compile(head).messages.flatMap((message) => message.content)
  const shown = parts.filter((part) => part.kind === "data").map((part) => part.kind === "data" ? part.data[0] : -1)
  assert.deepEqual(shown, [2, 3, 4], "the whole album of the newest exchange rides, past two pictures and past 250 bytes")
  assert.equal(parts.filter((part) => part.kind === "text" && part.text.startsWith("[video did not ride this window: video/mp4, 200 bytes")).length, 1, "the clip from the exchange before is named by reference")
  assert.match((parts.find((part) => part.kind === "text" && part.text.startsWith("[video did not ride")) as { text: string }).text, /load it to restore its native content for a model that takes video; for one that does not, write_file \(from\) it to the workspace, cut frames or a clip with ffmpeg/, "the road names both models and the workspace")
})

test("an album rides whole up to its byte budget; a piece past it, or past the native bound, stands by reference with the workspace road", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, { ...processorOptions, mediaBytes: 250 })
  const origin = processor.origin(root, argument(memory))
  const clip = (megabytes: number, fill: number): Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }> => ({ kind: "data", data: new Uint8Array(megabytes * 1024 * 1024).fill(fill), mediaType: "video/mp4" })
  // 18 MiB each stands under the 20 MiB piece bound; the third crosses the 48 MiB album budget; the 21 MiB one is past the bound on its own.
  const head = processor.input(origin, [{ kind: "text", text: "Four clips" }, clip(18, 1), clip(18, 2), clip(18, 3), clip(21, 4)])
  const parts = processor.compile(head).messages.flatMap((message) => message.content)
  assert.deepEqual(parts.filter((part) => part.kind === "data").map((part) => part.kind === "data" ? part.data[0] : -1), [1, 2], "two pieces fill the album budget")
  const named = parts.filter((part) => part.kind === "text" && part.text.startsWith("[video did not ride this window")).map((part) => part.kind === "text" ? part.text : "")
  assert.equal(named.length, 2)
  assert.match(named[0]!, /18874368 bytes, at sha256:[0-9a-f]{12,64}; load it to restore its native content for a model that takes video/, "past the album budget, load brings it back")
  assert.match(named[1]!, /22020096 bytes, at sha256:[0-9a-f]{12,64}; it stands in the record at that address; the native media limit is 20971520 bytes; write_file \(from\) it to the workspace, cut frames or a clip with ffmpeg, then read_file the frames/)
})

test("the pictures scroll by recency: the newest two pictures ride whole through every generation of their exchange, and an older one stands by reference within any budget", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, { ...processorOptions, mediaBytes: 100_000 })
  const origin = processor.origin(root, argument(memory))
  let head = processor.input(origin, [{ kind: "data", data: new Uint8Array(100).fill(7), mediaType: "image/png" }])
  const rode = (at: Address) => processor.compile(at).messages.flatMap((message) => message.content).filter((part) => part.kind === "data").length
  assert.equal(rode(head), 1, "the picture rides in the generation that receives it")
  const act = (at: Address, value: string): Address => {
    const called = processor.step(processor.state(at), ScriptedModel.call("store", { value }))
    const pending = processor.state(called)
    assert.equal(pending.status, "waiting")
    return pending.status === "waiting" ? processor.result(called, pending.tools[0]!.request, pending.tools[0]!.slot, appendValue(memory, { ok: value })) : called
  }
  head = act(head, "first act")
  assert.equal(rode(head), 1, "one generation later it still rides")
  head = act(head, "second act")
  assert.equal(rode(head), 1, "generations later it still rides: the exchange that received it is still the one the work is about")
  head = processor.input(head, [{ kind: "data", data: new Uint8Array(100).fill(8), mediaType: "image/png" }])
  head = processor.input(head, [{ kind: "data", data: new Uint8Array(100).fill(9), mediaType: "image/png" }])
  assert.equal(rode(head), 2, "the newest two ride whole")
  const parts = processor.compile(head).messages.flatMap((message) => message.content)
  assert.ok(parts.some((part) => part.kind === "text" && part.text.startsWith("[image did not ride this window: image/png, 100 bytes, at sha256:")), "the oldest stands by reference, one load away")
  // A picture read again is the road the window offers when it scrolled, not a repeat to name.
  const png = memory.append(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(92).fill(1)]), [])
  const look = (at: Address): Address => {
    const called = processor.step(processor.state(at), ScriptedModel.call("store", { value: "board.png" }))
    const pending = processor.state(called)
    return pending.status === "waiting" ? processor.result(called, pending.tools[0]!.request, pending.tools[0]!.slot, png) : called
  }
  head = look(look(head))
  const receipts = processor.compile(head).messages.flatMap((message) => message.content).filter((part) => part.kind === "text" && part.text.includes('"result":{"address":"sha256:') && part.text.includes('"mediaType":"image/png"'))
  assert.equal(receipts.length, 2, "two reads of the same picture")
  assert.ok(receipts.every((part) => part.kind === "text" && !part.text.includes("repeated")), "a picture answered alike twice is not named a repeat: re-reading it is the road the window offers")
})

test("a receipt names the argument it answers: a read_file value carries its path beside the address, whole reads inline as before and paged reads by their lines", () => {
  const memory = volatileMemory()
  const text = memory.append(bytes("alpha\nbeta\ngamma\n"), [])
  const reader: Tool = { definition: { name: "read_file", description: "a file", parameters: { type: "object" } }, execute: async () => text, window: readFileWindow }
  const root = descriptor(memory, "root", "ROOT", [toolDefinitionAddress(memory, reader.definition)])
  const processor = new Processor(memory, { ...processorOptions, tools: [reader] })
  const read = (at: Address, args: Record<string, Json>): Address => {
    const called = processor.step(processor.state(at), ScriptedModel.call("read_file", args))
    const pending = processor.state(called)
    return pending.status === "waiting" ? processor.result(called, pending.tools[0]!.request, pending.tools[0]!.slot, text) : called
  }
  let head = read(processor.origin(root, argument(memory)), { path: "notes/a.txt" })
  const receipts = (at: Address) => processor.compile(at).messages.flatMap((message) => message.content).filter((part) => part.kind === "text" && part.text.includes('"result":{')).map((part) => (part as { text: string }).text)
  assert.match(receipts(head).at(-1)!, /"result":\{"address":"sha256:[0-9a-f]{12}","path":"notes\/a.txt","content":"1\\talpha\\n2\\tbeta\\n3\\tgamma"\}/, "a whole read: the path, then the lines whole as before, no partial view")
  head = read(head, { path: "notes/a.txt", start_line: 2, end_line: 2 })
  assert.match(receipts(head).at(-1)!, /"result":\{"address":"sha256:[0-9a-f]{12}","path":"notes\/a.txt","content":"Partial view of this Block[^"]*showing lines 2:2; continue with read_file \{\\"path\\":\\"notes\/a.txt\\",\\"start_line\\":3,\\"end_line\\":3\}/, "a paged read: the path, then the lines and the road to the next page")
})

test("a reader is total where the intent is single: an argument of one key the tool does not take, holding the tool's own fields, is that argument", () => {
  const memory = volatileMemory()
  let seen: Json | undefined
  const probe: Tool = { definition: { name: "probe", description: "a probe", parameters: { type: "object", required: ["path"], properties: { path: { type: "string" }, text: { type: "string" } } } }, execute: async (held, invocation) => { seen = decodeJson(held.get(invocation.argument)!.data()); return appendValue(held, { ok: true }) } }
  const root = descriptor(memory, "root", "ROOT", [toolDefinitionAddress(memory, probe.definition)])
  const processor = new Processor(memory, { ...processorOptions, tools: [probe] })
  const call = (args: Json): Json | undefined => {
    const called = processor.step(processor.state(processor.origin(root, argument(memory))), ScriptedModel.call("probe", args))
    const pending = processor.state(called)
    assert.equal(pending.status, "waiting")
    return pending.status === "waiting" ? decodeJson(memory.get(pending.tools[0]!.argument)!.data()) : undefined
  }
  assert.deepEqual(call({ 'invoke name="probe"': { path: "a.txt", text: "hello" } }), { path: "a.txt", text: "hello" }, "the leaked markup's key is read through")
  assert.deepEqual(call({ path: "a.txt" }), { path: "a.txt" }, "a plain argument is itself")
  // What is not the tool's argument is refused at the one door, by the tool's own schema, in words that name the
  // field: nothing is recorded or run, and no tool checks its fields again by hand.
  const refused = (args: Json): string => {
    const head = processor.step(processor.state(processor.origin(root, argument(memory))), ScriptedModel.call("probe", args))
    assert.equal(processor.state(head).status, "ready", "a refused generation leaves the line ready for the next")
    return messageText(processor.compile(head).messages.at(-1))
  }
  assert.match(refused({ wrapper: { other: 1 } }), /probe arguments: missing required field path/, "an unknown key over fields the tool does not take is refused by the schema, the missing field named")
  assert.match(refused({ wrapper: { text: "x" } }), /probe arguments: missing required field path/, "an inner object missing a required field is not the argument")
  assert.match(refused({}), /probe arguments: missing required field path/, "an empty argument says which field it lacks, never that it \"did not arrive whole\"")
  assert.match(refused({ path: 7 }), /probe arguments\.path: expected string, received number/, "a value of the wrong type is named with its path")
  void seen
})

test("the window's notation is never the model's content: a block tag or a label the model echoed around its words is stripped, the words stand, and words that were nothing but notation are no words", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const said = (text: string): string => {
    const head = processor.step(processor.state(processor.origin(root, argument(memory))), { items: [{ kind: "text", text }], finishReason: "stop" })
    const event = readEvent(memory, head)
    if (event.kind === "rejection") return `rejected: ${event.reason}`
    assert.equal(event.kind, "return", "words alone at the root are the return")
    return event.kind === "return" ? decodeContent(memory.get(event.value)!).filter((part): part is Extract<typeof part, { kind: "text" }> => part.kind === "text").map((part) => part.text).join("|") : ""
  }
  assert.equal(said('<block address="sha256:0123456789abcdef">\nthe words\n</block>'), "the words", "the xml notation echoed with an invented address is stripped, not refused")
  assert.equal(said("[sha256:0123456789ab]\nthe words"), "the words", "the line notation echoed as a label on its own line is stripped")
  assert.equal(said("[address=sha256:0123456789ab]\nthe words"), "the words", "the keyed bracket echoed as a label on its own line is stripped")
  assert.equal(said("[address=sha256:0123456789ab] the words on the same line"), "the words on the same line", "the label at the head of a line is the notation whatever follows it on the line")
  assert.equal(said("=sha256:4cd0fb92c80c]\n\n\nΚαι αυτή είναι όλη η ιστορία"), "Και αυτή είναι όλη η ιστορία", "the tail of a label the router split off stands before the words and is stripped")
  assert.equal(said("address=sha256:4cd0fb92c80c]\nthe words"), "the words")
  assert.match(said("[address=sha256:c1a8a2a4cb35"), /^rejected: the generation ended before any text or tool call/, "the head of a label alone is no words")
  assert.equal(said("the words\n[address=sha256:c1a8a2a4cb35"), "the words", "an unclosed label after the words is the notation")
  assert.equal(said("the words.[address=sha256:c1a8a2a4cb35]"), "the words.", "a closed label glued to the tail of the words is the notation too")
  assert.equal(said("the words.[address=sha256:c1a8a2a4cb35] ."), "the words.", "a closed label followed by a stray full stop is the notation too")
  assert.equal(said("the words.[address=sha256:c1a8a2a4cb35] address=sha256:c1a8a2a4cb35] ."), "the words.", "labels echoed twice at the tail are the notation, the second without its bracket")
  assert.equal(said("256:c5d77c2d68de] The Name filter needs the full name"), "The Name filter needs the full name", "a label whose head the router cut off is the notation still")
  assert.match(said("see sha256:0123456789ab for the receipt"), /^rejected: content names no visible Block/, "a reference inside the prose is the model's own and stands to the visibility check")
  assert.match(said('<block address="sha256:0123456789ab"></block>'), /^rejected: the generation ended before any text or tool call/, "words that were nothing but notation are no words")
})

test("a picture leaves the window after the exchange that follows it, whatever the budget, and load brings it back for the exchange that asks", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, { ...processorOptions, mediaBytes: 100_000 })
  const origin = processor.origin(root, argument(memory))
  const rode = (at: Address) => processor.compile(at).messages.flatMap((message) => message.content).filter((part) => part.kind === "data").length
  const named = (at: Address) => processor.compile(at).messages.flatMap((message) => message.content).filter((part) => part.kind === "text" && part.text.startsWith("[video did not ride this window: video/mp4, 100 bytes, at sha256:")).length
  let head = processor.input(origin, [{ kind: "text", text: "what is in this clip?" }, { kind: "data", data: new Uint8Array(100).fill(5), mediaType: "video/mp4" }])
  assert.equal(rode(head), 1, "the clip rides in the exchange that received it")
  head = processor.step(processor.state(head), ScriptedModel.say("A short clip."))
  head = processor.input(head, [{ kind: "text", text: "and at the end?" }])
  assert.equal(rode(head), 1, "the next exchange is still about the clip: it rides whole")
  head = processor.step(processor.state(head), ScriptedModel.say("It fades out."))
  head = processor.input(head, [{ kind: "text", text: "ping" }])
  assert.equal(rode(head), 0, "two exchanges later the talk has moved on: the clip stands by reference, not in every request")
  assert.equal(named(head), 1)
  // The road back: a load whose receipt carries the media rides for the exchange that asked and the next one.
  const mp4 = memory.append(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, ...new Array(88).fill(2)]), [])
  const called = processor.step(processor.state(head), ScriptedModel.call("store", { value: "clip.mp4" }))
  const pending = processor.state(called)
  assert.equal(pending.status, "waiting")
  head = pending.status === "waiting" ? processor.result(called, pending.tools[0]!.request, pending.tools[0]!.slot, mp4) : called
  assert.equal(rode(head), 1, "the loaded clip rides again")
  head = processor.step(processor.state(head), ScriptedModel.say("Here it is."))
  head = processor.input(head, [{ kind: "text", text: "thanks" }])
  assert.equal(rode(head), 1, "and through the next exchange")
  head = processor.step(processor.state(head), ScriptedModel.say("Any time."))
  head = processor.input(head, [{ kind: "text", text: "bye" }])
  assert.equal(rode(head), 0, "then it stands by reference again")
})

test("a call takes the defaults its tool's schema states: a field both required and defaulted is filled at the one door, so a model that read the default and wrote {} is not refused for it", () => {
  const memory = volatileMemory()
  // The shape a connection's tool has: generated from code, it lists a defaulted field as required.
  const shot: Tool = { definition: { name: "shot", description: "capture", parameters: { type: "object", additionalProperties: false, required: ["scale"],
    properties: { scale: { type: "string", enum: ["css", "device"], default: "css" }, fullPage: { type: "boolean", default: false }, area: { type: "object", required: ["unit"], properties: { unit: { type: "string", default: "px" }, width: { type: "integer" } } } } } },
    execute: async (_held, invocation) => invocation.argument }
  const root = descriptor(memory, "root", "ROOT", [toolDefinitionAddress(memory, shot.definition)])
  const processor = new Processor(memory, { ...processorOptions, tools: [shot] })
  const admitted = (args: Json): Json => {
    const pending = processor.state(processor.step(processor.state(processor.origin(root, argument(memory))), ScriptedModel.call("shot", args)))
    assert.equal(pending.status, "waiting", "the call is admitted")
    return pending.status === "waiting" ? decodeJson(memory.get(pending.tools[0]!.argument)!.data()) : null
  }
  assert.deepEqual(admitted({}), { scale: "css" }, "the required field takes its default; an optional one stays absent")
  assert.deepEqual(admitted({ scale: "device" }), { scale: "device" }, "a value the call names stands")
  assert.deepEqual(admitted({ area: { width: 3 } }), { scale: "css", area: { width: 3, unit: "px" } }, "and so at any depth of objects the call holds")
  const head = processor.step(processor.state(processor.origin(root, argument(memory))), ScriptedModel.call("shot", { scale: "huge" }))
  assert.match(messageText(processor.compile(head).messages.at(-1)), /shot arguments\.scale: expected one of \["css","device"\]/, "a value outside the schema is still refused, by name")
})

test("a call's nested JSON quoted as a string is read by the shape its schema asks: an edit sent as JSON text is the edit, and a field that may be text stays text", () => {
  // Phone 2026-09-21: an edit_file call sent its edits as JSON strings, was refused twice, and retyped a 7.9 KB block
  // each time. A string where only an object or an array is asked, that parses as one, is that value.
  const memory = volatileMemory()
  const edit: Tool = { definition: { name: "edit", description: "edit a file", parameters: { type: "object", additionalProperties: false, required: ["path", "edits"],
    properties: { path: { type: "string" }, note: { type: ["string", "object"] }, edits: { type: "array", items: { type: "object", required: ["old", "new"], properties: { old: { type: "string" }, new: { type: "string" } } } } } } },
    execute: async (_held, invocation) => invocation.argument }
  const root = descriptor(memory, "root", "ROOT", [toolDefinitionAddress(memory, edit.definition)])
  const processor = new Processor(memory, { ...processorOptions, tools: [edit] })
  const admitted = (args: Json): Json => {
    const pending = processor.state(processor.step(processor.state(processor.origin(root, argument(memory))), ScriptedModel.call("edit", args)))
    assert.equal(pending.status, "waiting", "the call is admitted")
    return pending.status === "waiting" ? decodeJson(memory.get(pending.tools[0]!.argument)!.data()) : null
  }
  assert.deepEqual(admitted({ path: "a.html", edits: ['{"old":"a","new":"b"}'] }), { path: "a.html", edits: [{ old: "a", new: "b" }] }, "an item quoted as JSON is the item")
  assert.deepEqual(admitted({ path: "a.html", edits: '[{"old":"a","new":"b"}]' }), { path: "a.html", edits: [{ old: "a", new: "b" }] }, "and so is a whole array")
  assert.deepEqual(admitted({ path: "{\"x\":1}", note: "{\"y\":2}", edits: [] }), { path: "{\"x\":1}", note: "{\"y\":2}", edits: [] }, "a field that may be a string stays the string it is")
})

test("a picture a receipt names is shown as the picture: a screenshot's receipt is never followed by a read of its file", async () => {
  // Phone 2026-09-20..23: every one of 30 browser screenshots was followed by read_file of the PNG its receipt named.
  const memory = volatileMemory()
  const png = memory.append(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]), [])
  const shot: Tool = { definition: { name: "shot", description: "screenshot", parameters: { type: "object", additionalProperties: false } },
    execute: async () => appendValue(memory, { ok: true, media: [{ path: ".mcp/results-x/1.png", mimeType: "image/png", image: reference(png) }] }) }
  const root = descriptor(memory, "root", "ROOT", [toolDefinitionAddress(memory, shot.definition)])
  const processor = new Processor(memory, { ...processorOptions, tools: [shot] })
  const waiting = processor.state(processor.step(processor.state(processor.origin(root, argument(memory))), ScriptedModel.call("shot", {})))
  assert.equal(waiting.status, "waiting")
  const tool = waiting.status === "waiting" ? waiting.tools[0]! : undefined
  const head = processor.result(waiting.registers.head, tool!.request, tool!.slot, await shot.execute(memory, tool!))
  const receipt = processor.compile(head).messages.findLast(message => message.role === "tool")!
  assert.ok(receipt.content.some(part => part.kind === "data" && part.mediaType === "image/png" && part.address === png.toString()), "the receipt carries the picture itself")
})

test("a field a tool does not take is refused with what it does take, read from its schema: a tool that takes nothing says pass {}", () => {
  const memory = volatileMemory()
  const bare: Tool = { definition: { name: "bare", description: "takes nothing", parameters: { type: "object", additionalProperties: false } }, execute: async (_held, invocation) => invocation.argument }
  const two: Tool = { definition: { name: "two", description: "takes two", parameters: { type: "object", additionalProperties: false, properties: { path: { type: "string" }, text: { type: "string" } } } }, execute: async (_held, invocation) => invocation.argument }
  const root = descriptor(memory, "root", "ROOT", [toolDefinitionAddress(memory, bare.definition), toolDefinitionAddress(memory, two.definition)])
  const processor = new Processor(memory, { ...processorOptions, tools: [bare, two] })
  const refused = (tool: string, args: Json): string => messageText(processor.compile(processor.step(processor.state(processor.origin(root, argument(memory))), ScriptedModel.call(tool, args))).messages.at(-1))
  assert.match(refused("bare", { request: "do it" }), /bare arguments: request is not a field here; this takes no fields: pass \{\}/)
  assert.match(refused("two", { command: "ls" }), /two arguments: command is not a field here; the fields are path, text/)
})
