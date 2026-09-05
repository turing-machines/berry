import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { link } from "../compiler/link.ts"
import type { ContextDescriptorSource } from "../compiler/source-format.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Processor } from "../processor/processor.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { encodeHex } from "../processor/hex.ts"
import type { Tool } from "../processor/invocation.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { Model } from "../processor/model.ts"
import { appendEvent, invocationAt, readEvent, requestId } from "../processor/record.ts"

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
    for (const tool of descriptor.tools) if (!found.has(readContextDescriptor(memory, tool).name)) visit(tool)
  }
  visit(importBundle(memory, bundle))
  return [...found].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
}

const resultMessages = (context: Parameters<Model["generate"]>[0]) => context.messages.filter((message) => message.role === "tool")
const messageText = (message: Parameters<Model["generate"]>[0]["messages"][number] | undefined): string => message?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""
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
  const root = memory.append(bytes("root"), [leaf, leaf])

  assert.equal(memory.append(bytes("root"), [leaf]).toString(), root.toString())
  assert.deepEqual(memory.get(root)?.data(), bytes("root"))
  assert.deepEqual(memory.get(root)?.edges.map(String), [leaf.toString()])
  assert.equal(root.toString(), new Block(bytes("root"), [leaf]).address.toString())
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
  const root = link(memory, {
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

test("source compilation emits ContextDescriptor closure and erases source syntax", () => {
  const bundle = compileSeed(readSource(new URL("../seed", import.meta.url).pathname), "shell")
  const memory = volatileMemory()
  const root = importBundle(memory, bundle)
  const shell = readContextDescriptor(memory, root)
  const tools = shell.tools.map((address) => readContextDescriptor(memory, address)).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
  const language = tools[0]

  assert.ok(language !== undefined)
  assert.equal(shell.name, "shell")
  assert.deepEqual(tools.map((tool) => tool.name), ["language"])
  assert.equal(language.tools.length, 0)
  assert.deepEqual(language.parameters["required"], ["task"])
  const languageSystem = memory.get(language.system)
  assert.ok(languageSystem !== undefined)
  assert.match(new TextDecoder().decode(languageSystem.data()), /write_file[\s\S]*build[\s\S]*call/)
  assert.equal(closure(memory, root).length, 4)
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const context = processor.compile(origin)
  assert.deepEqual(context.tools.map((tool) => tool.name), ["language", "load", "store", "call", "return"])
  assert.doesNotMatch(context.system, /frontmatter|SKILL\.md|Programs:/)
  assert.match(messageText(context.messages[0]), /^argument \{\}/)
  const caller = processor.step(processor.state(origin), ScriptedModel.call("language", { task: "create a program" }))
  const waiting = processor.state(caller)
  const child = waiting.status === "waiting" ? waiting.children[0]?.head : undefined
  assert.ok(child !== undefined)
  const guide = processor.compile(child).system
  assert.match(guide, /source Block may contain one\s+definition or several/)
  assert.match(guide, /There is no\s+execution-selector field/)
  assert.match(guide, /Classical computer execution remains a world-tool action/)

  const workflowMemory = volatileMemory()
  const workflow = importBundle(workflowMemory, compileSeed(readSource(new URL("./fixtures/workflow", import.meta.url).pathname), "workflow"))
  assert.equal(readContextDescriptor(workflowMemory, workflow).name, "workflow")
  assert.equal(closure(workflowMemory, workflow).length, 16)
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

test("Processor lowers a ContextDescriptor tool to canonical invocation and preserves tag", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const initial = processor.compile(origin)
  assert.ok(initial.tools.some((tool) => tool.name === "child"))
  assert.equal(Object.isFrozen(initial.addresses), true)
  assert.equal(initial.addresses.includes(child.toString()), false)
  const input = processor.input(origin, [{ kind: "text", text: "run" }])
  let caller = processor.step(processor.state(input), ScriptedModel.call("child", { job: "x" }))
  const waiting = processor.state(caller)
  assert.equal(waiting.status, "waiting")
  const frame = waiting.status === "waiting" ? waiting.children[0]?.head : undefined

  assert.ok(frame !== undefined)
  const redundant = appendEvent(memory, { kind: "selection", predecessor: caller, head: frame })
  assert.throws(() => processor.state(redundant), /selection does not advance/)
  assert.equal(processor.compile(caller).addresses.includes(child.toString()), false)
  const childRegisters = processor.registers(frame)
  const frameEvent = readEvent(memory, frame)
  assert.equal(frameEvent.kind, "frame")
  assert.equal(processor.compile(frame).request, frameEvent.kind === "frame" ? requestId(frameEvent.request, frameEvent.slot) : undefined)
  assert.equal(childRegisters.tag.toString(), origin.toString())
  assert.equal(childRegisters.base.toString(), frame.toString())
  const childContext = processor.compile(frame)
  assert.equal(childContext.argument, argument(memory, { job: "x" }).toString())
  assert.match(messageText(childContext.messages[0]), /^argument \{"job":"x"\}/)
  assert.deepEqual(childContext.tools.map((tool) => tool.name), ["load", "store", "call", "return"])

  const returned = processor.step(processor.state(frame), ScriptedModel.say("done"))
  caller = processor.select(caller, returned)
  const joined = processor.join(caller, returned)
  assert.equal(processor.state(joined).status, "ready")
  const context = processor.compile(joined)
  const projected = context.messages.at(-1)
  const returnedEvent = readEvent(memory, returned)
  assert.ok(returnedEvent.kind === "return")
  assert.equal(context.addresses.includes(returnedEvent.predecessor.toString()), false)
  assert.equal(projected?.role, "tool")
  assert.equal(projected?.role === "tool" ? projected.value : undefined, returnedEvent.kind === "return" ? returnedEvent.value.toString() : undefined)
  assert.equal(messageText(projected), "done")
  const request = processor.compile(joined).messages.find((message) => message.role === "assistant" && message.calls !== undefined)
  assert.equal(request?.role === "assistant" ? request.calls?.[0]?.tool : undefined, "child")
})

test("raw call materializes a JSON argument while retaining Address arguments", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", `ROOT ${child}`, [], [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const caller = processor.step(processor.state(origin), ScriptedModel.call("call", {
    tool: child.toString(),
    argument: { query: "value" },
  }))
  const waiting = processor.state(caller)
  assert.equal(waiting.status, "waiting")
  const frame = waiting.status === "waiting" ? waiting.children[0]?.head : undefined
  assert.ok(frame !== undefined)
  const opened = readEvent(memory, frame)
  assert.equal(opened.kind, "frame")
  const held = opened.kind === "frame" ? invocationAt(memory, opened.request, opened.slot) : undefined
  assert.ok(held?.kind === "invoke")
  assert.deepEqual(held?.kind === "invoke" ? decodeJson(memory.get(held.argument)!.data()) : undefined, { query: "value" })
  assert.match(messageText(processor.compile(frame).messages[0]), /^argument \{"query":"value"\}/)
  const replay = processor.compile(caller).messages.at(-1)
  assert.deepEqual(replay?.role === "assistant" ? replay.calls?.[0]?.args : undefined, { tool: child.toString(), argument: { query: "value" } })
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
  const root = descriptor(memory, "root", `ROOT ${left} ${right}`, [], [left, right])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  const data = bytes("joined")
  const stored = new Block(data, [left, right]).address
  const storeArgs = { data: encodeHex(data), edges: [right.toString(), left.toString()] }
  const formerStoreEnvelope = new Block(encodeJson(storeArgs), [left, right]).address

  let head = processor.step(processor.state(origin), ScriptedModel.call("store", storeArgs))
  const storeInvocation = invocationAt(memory, head, 0)
  assert.equal(storeInvocation.argument.toString(), stored.toString())
  assert.equal(memory.get(formerStoreEnvelope), undefined)
  assert.deepEqual(memory.get(stored)?.data(), data)
  assert.deepEqual(memory.get(stored)?.edges.map(String), [left, right].sort((a, b) => Address.compare(a, b)).map(String))
  const storeCall = processor.compile(head).messages.at(-1)
  assert.deepEqual(storeCall?.role === "assistant" ? storeCall.calls?.[0] : undefined, {
    id: `${head}:0`,
    tool: "store",
    args: { data: encodeHex(data), edges: memory.get(stored)?.edges.map(String) },
  })
  head = await executeResult(processor, memory, head)

  const loadRequest = processor.step(processor.state(head), ScriptedModel.call("load", { from: stored.toString() }))
  const loadInvocation = invocationAt(memory, loadRequest, 0)
  const loadArgument = new Block(encodeJson({ offset: 0, length: processorOptions.resultBytes }), [stored]).address
  assert.equal(loadInvocation.argument.toString(), loadArgument.toString())
  const loadCall = processor.compile(loadRequest).messages.at(-1)
  assert.deepEqual(loadCall?.role === "assistant" ? loadCall.calls?.[0] : undefined, {
    id: `${loadRequest}:0`,
    tool: "load",
    args: { from: stored.toString(), offset: 0, length: processorOptions.resultBytes },
  })
  head = await executeResult(processor, memory, loadRequest)
  const loaded = processor.compile(head).messages.at(-1)
  assert.equal(loaded?.role === "tool" ? loaded.value : undefined, stored.toString())
})

test("result projection folds every large Block and load reads bounded spans", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, { resultBytes: 4 })
  const origin = processor.origin(root, argument(memory))
  let head = processor.step(processor.state(origin), ScriptedModel.call("store", { data: encodeHex(bytes("abcdefgh")), edges: [] }))
  const stored = invocationAt(memory, head, 0).argument
  head = await executeResult(processor, memory, head)
  const folded = messageText(processor.compile(head).messages.at(-1))
  assert.match(folded, /^abcd\nvalue [0-9a-f]{64} · 8 bytes · showing 0:4; continue with load/)
  assert.ok(processor.compile(head).addresses.includes(stored.toString()))

  head = processor.step(processor.state(head), ScriptedModel.call("load", { from: stored.toString(), offset: 4, length: 4 }))
  head = await executeResult(processor, memory, head)
  assert.equal(messageText(processor.compile(head).messages.at(-1)), "efgh")
  assert.equal(new TextDecoder().decode(memory.get(stored)!.data()), "abcdefgh")
})

test("call and return symmetrically lower JSON values or retain visible Addresses", async () => {
  const memory = volatileMemory()
  const compiler = descriptor(memory, "compiler", "COMPILER")
  const root = descriptor(memory, "root", "ROOT", [compiler])
  const processor = new Processor(memory, processorOptions)
  const hidden = memory.append(bytes("hidden"), [])
  const origin = processor.origin(root, argument(memory))

  const rejected = processor.step(processor.state(origin), {
    items: [{ kind: "call", tool: "return", arguments: { value: hidden.toString() } }],
    finishReason: "tool",
  })
  const rejection = readEvent(memory, rejected)
  assert.equal(rejection.kind, "rejection")
  assert.match(rejection.kind === "rejection" ? rejection.reason : "", /not visible/)

  let caller = processor.step(processor.state(rejected), ScriptedModel.call("compiler", {}))
  const waiting = processor.state(caller)
  assert.equal(waiting.status, "waiting")
  let child = waiting.status === "waiting" ? waiting.children[0]?.head : undefined
  assert.ok(child !== undefined)

  const programText = new Block(bytes("PROGRAM"), []).address
  child = processor.step(processor.state(child), ScriptedModel.call("store", { data: encodeHex(bytes("PROGRAM")), edges: [] }))
  child = await executeResult(processor, memory, child)
  caller = processor.select(caller, child)

  const programEdges = edgeSet([programText])
  const programData = contextDescriptorData(
    { name: "program", description: "program", parameters: schema },
    programEdges.findIndex((edge) => edge.equals(programText)),
  )
  const program = new Block(programData, programEdges).address
  child = processor.step(processor.state(child), ScriptedModel.call("store", { data: encodeHex(programData), edges: programEdges.map(String) }))
  child = await executeResult(processor, memory, child)
  caller = processor.select(caller, child)

  child = processor.step(processor.state(child), {
    items: [
      { kind: "text", text: "PROGRAM_BUILT" },
      { kind: "call", tool: "return", arguments: { value: program.toString() } },
    ],
    finishReason: "tool",
  })
  caller = processor.select(caller, child)
  const joined = processor.join(caller, child)
  const context = processor.compile(joined)
  const returnedProgram = context.messages.at(-1)
  assert.equal(messageText(returnedProgram), "PROGRAM_BUILT")
  assert.equal(returnedProgram?.role === "tool" ? returnedProgram.value : undefined, program.toString())
  assert.ok(context.addresses.includes(program.toString()))

  const launched = processor.step(processor.state(joined), ScriptedModel.call("call", { tool: program.toString(), argument: "payload" }))
  const running = processor.state(launched)
  assert.equal(running.status, "waiting")
  assert.equal(running.status === "waiting" ? processor.compile(running.children[0]!.head).system : undefined, "PROGRAM")
  const programArgument = running.status === "waiting" ? processor.compile(running.children[0]!.head).argument : undefined
  assert.deepEqual(programArgument === undefined ? undefined : decodeJson(memory.get(Address.parse(programArgument))!.data()), "payload")

  const returnedJson = processor.step(processor.state(running.status === "waiting" ? running.children[0]!.head : origin), ScriptedModel.call("return", { value: { ok: true } }))
  const returnedJsonEvent = readEvent(memory, returnedJson)
  assert.equal(returnedJsonEvent.kind, "return")
  assert.deepEqual(returnedJsonEvent.kind === "return" ? decodeJson(memory.get(returnedJsonEvent.value)!.data()) : undefined, { ok: true })
})

test("return materializes every non-Address JSON value", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root", "ROOT")
  const processor = new Processor(memory, processorOptions)
  const values: readonly Json[] = [null, false, 7, "result", ["a", 1], { ok: true }]

  for (const value of values) {
    const origin = processor.origin(root, argument(memory))
    const terminal = processor.step(processor.state(origin), ScriptedModel.call("return", { value }))
    const returned = readEvent(memory, terminal)
    assert.equal(returned.kind, "return")
    assert.deepEqual(returned.kind === "return" ? decodeJson(memory.get(returned.value)!.data()) : undefined, value)
  }
})

test("an empty return presentation projects a JSON string as text", () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child", "CHILD")
  const root = descriptor(memory, "root", "ROOT", [child])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))
  let caller = processor.step(processor.state(origin), ScriptedModel.call("child", {}))
  const waiting = processor.state(caller)
  let head = waiting.status === "waiting" ? waiting.children[0]?.head : undefined
  assert.ok(head !== undefined)
  head = processor.step(processor.state(head), ScriptedModel.call("return", { value: "CHILD_VALUE" }))
  caller = processor.select(caller, head)
  caller = processor.join(caller, head)

  const result = processor.compile(caller).messages.at(-1)
  assert.equal(messageText(result), "CHILD_VALUE")
  assert.deepEqual(result?.role === "tool" ? decodeJson(memory.get(Address.parse(result.value))!.data()) : undefined, "CHILD_VALUE")
})

test("an argument Address transfers one visible graph value into a child", async () => {
  const memory = volatileMemory()
  const payload = memory.append(bytes("payload"), [])
  const artifact = memory.append(bytes("artifact"), [payload])
  const producer = descriptor(memory, "producer", `PRODUCER ${artifact}`, [], [artifact])
  const consumer = descriptor(memory, "consumer", "CONSUMER")
  const root = descriptor(memory, "root", `ROOT ${consumer}`, [producer], [consumer])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(root, argument(memory))

  let caller = processor.step(processor.state(origin), ScriptedModel.call("producer", {}))
  let waiting = processor.state(caller)
  let child = waiting.status === "waiting" ? waiting.children[0]?.head : undefined
  assert.ok(child !== undefined)
  child = processor.step(processor.state(child), ScriptedModel.call("return", { value: artifact.toString() }))
  caller = processor.select(caller, child)
  caller = processor.join(caller, child)
  assert.ok(processor.compile(caller).addresses.includes(artifact.toString()))
  const hidden = memory.append(bytes("hidden"), [])
  const rejected = processor.step(processor.state(caller), ScriptedModel.call("call", {
    tool: consumer.toString(),
    argument: hidden.toString(),
  }))
  const rejection = readEvent(memory, rejected)
  assert.equal(rejection.kind, "rejection")
  assert.match(rejection.kind === "rejection" ? rejection.reason : "", /call\.argument is not visible/)

  caller = processor.step(processor.state(rejected), ScriptedModel.call("call", {
    tool: consumer.toString(),
    argument: artifact.toString(),
  }))
  waiting = processor.state(caller)
  child = waiting.status === "waiting" ? waiting.children[0]?.head : undefined
  assert.ok(child !== undefined)
  const frame = readEvent(memory, child)
  assert.equal(frame.kind, "frame")
  const call = frame.kind === "frame" ? invocationAt(memory, frame.request, frame.slot) : undefined
  assert.ok(call?.kind === "invoke" && call.argument.equals(artifact))
  assert.ok(frame.kind === "frame" && memory.get(frame.request)?.edges.some((edge) => edge.equals(artifact)))
  const context = processor.compile(child)
  assert.equal(context.argument, artifact.toString())
  assert.ok(context.addresses.includes(artifact.toString()))

  child = processor.step(processor.state(child), ScriptedModel.call("load", { from: artifact.toString() }))
  child = await executeResult(processor, memory, child)
  assert.match(messageText(processor.compile(child).messages.at(-1)), /artifact/)
  assert.ok(processor.compile(child).addresses.includes(payload.toString()))
  child = processor.step(processor.state(child), ScriptedModel.call("load", { from: payload.toString() }))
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
  const childFrame = waiting.status === "waiting" ? waiting.children[0]?.head : undefined
  assert.ok(childFrame !== undefined)
  const childWaiting = processor.step(processor.state(childFrame), ScriptedModel.call("grandchild", {}))

  assert.equal(processor.status(childWaiting), "waiting")
  assert.throws(() => processor.step(processor.state(childWaiting), ScriptedModel.say("too early")), /waiting/)
  assert.throws(() => processor.join(caller, childWaiting), /not terminal/)
})

test("Machine records each arrival and resumes after a native ContextDescriptor call batch", async () => {
  const source = volatileMemory()
  const a = descriptor(source, "a", "A")
  const b = descriptor(source, "b", "B")
  const root = descriptor(source, "root", "ROOT", [a, b])
  const rootModel = new ScriptedModel([
    ScriptedModel.bundle({ tool: "a", args: {} }, { tool: "b", args: {} }),
    ScriptedModel.say("ROOT_DONE"),
  ])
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
  const origin = machine.start(exportBundle(source, root), argument(memory)).tag
  machine.input([{ kind: "text", text: "run" }])
  const result = await machine.run(8)

  assert.equal(result.steps, 4)
  assert.equal(machine.status, "terminal")
  assert.equal(machine.registers.tag.toString(), origin.toString())
  assert.equal(messageText(machine.compile().messages.at(-1)), "ROOT_DONE")
  const results = resultMessages(machine.compile())
  assert.match(messageText(results[0]), /B_DONE/)
  assert.match(messageText(results[1]), /A_DONE/)
  assert.equal(rootModel.contexts.length, 2)
  assert.equal(resultMessages(rootModel.contexts[1]!).length, 2)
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
  const rootModel = new ScriptedModel([
    ScriptedModel.bundle({ tool: "failing", args: {} }, { tool: "sibling", args: {} }),
    ScriptedModel.say("ROOT_RECOVERED"),
  ])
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
  machine.start(exportBundle(source, root), argument(memory))

  const result = await machine.run(8)

  assert.equal(result.steps, 4)
  assert.equal(machine.status, "terminal")
  assert.equal(siblingCompleted, true)
  assert.equal(messageText(machine.compile().messages.at(-1)), "ROOT_RECOVERED")
  const returned = resultMessages(rootModel.contexts[1]!)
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
      const results = resultMessages(context).length
      if (context.system === "A") return ScriptedModel.say("A_DONE")
      if (context.system === "B") return ScriptedModel.say("B_DONE")
      if (context.system === "MIDDLE" && results === 0) {
        assert.deepEqual(context.tools.map((tool) => tool.name), ["a", "b", "load", "store", "call", "return"])
        return ScriptedModel.bundle({ tool: "a", args: {} }, { tool: "b", args: {} })
      }
      if (context.system === "MIDDLE") return ScriptedModel.say("MIDDLE_DONE")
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
  machine.start(exportBundle(source, root), argument(memory))
  const result = await machine.run(12)

  assert.equal(machine.status, "terminal")
  assert.equal(result.steps, 6)
  assert.equal(selected.get(root.toString()), 2)
  assert.equal(selected.get(middle.toString()), 2)
  assert.equal(selected.get(a.toString()), 1)
  assert.equal(selected.get(b.toString()), 1)
})

test("Machine feeds rejected generations and connected-tool failures back to the Model", async () => {
  const source = volatileMemory()
  const root = descriptor(source, "root", "ROOT")
  const memory = volatileMemory()
  const failing: Tool = {
    definition: { name: "failing", description: "fails", parameters: schema },
    encode: (standing, _context, args) => standing.append(encodeJson(args), []),
    project: (held) => decodeJson(held.data()) as Readonly<Record<string, Json>>,
    execute: () => Promise.reject(new Error("expected domain failure")),
  }
  const model = new ScriptedModel([
    ScriptedModel.call("call", { tool: "not-an-address", argument: "also-not-an-address" }),
    ScriptedModel.call("failing", {}),
    ScriptedModel.say("recovered"),
  ])
  const machine = new Machine({ memory, heads: new VolatileHead(), model: () => model, resultBytes: processorOptions.resultBytes, tools: [failing] })
  machine.start(exportBundle(source, root), argument(memory))

  const result = await machine.run(6)

  assert.equal(result.steps, 3)
  assert.equal(machine.status, "terminal")
  assert.match(messageText(model.contexts[1]?.messages.at(-1)), /generation rejected: call\.tool is not an address/)
  assert.match(messageText(model.contexts[2]?.messages.at(-1)), /expected domain failure/)
  assert.deepEqual(machine.trace().events.map(({ event }) => event.kind), ["origin", "rejection", "output", "result", "return"])
})
