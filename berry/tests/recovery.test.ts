import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { FileHead } from "../adapters/file-storage.ts"
import { ModelExecutor } from "../adapters/model-executor.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { executorData } from "../processor/executor.ts"
import type { Model } from "../processor/model.ts"
import { Processor } from "../processor/processor.ts"
import { encodeJson } from "../processor/json.ts"
import { decodeArgument, type Tool } from "../processor/invocation.ts"
import type { Computer, ComputerEvent } from "../world/computer.ts"
import { ComputerTools } from "../world/computer-tools.ts"

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })

const descriptor = (memory: Memory, name: string, tools: readonly ReturnType<Memory["append"]>[] = []) => {
  const executor = memory.append(executorData("model"), [])
  const entry = memory.append(bytes(name), [])
  const edges = edgeSet([executor, entry, ...tools])
  return memory.append(contextDescriptorData(
    { name, description: name, parameters: schema },
    edges.findIndex((edge) => edge.equals(executor)),
    edges.findIndex((edge) => edge.equals(entry)),
  ), edges)
}

const text = (context: Parameters<Model["generate"]>[0]): string => context.messages.at(-1)?.content
  .flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""

test("every selected child head survives restart through the root head", async () => {
  for (const cut of [1, 2, 3, 4]) {
    const source = volatileMemory()
    const leaf = descriptor(source, "leaf")
    const middle = descriptor(source, "middle", [leaf])
    const root = descriptor(source, "root", [middle])
    const memory = volatileMemory()
    const heads = new VolatileHead()
    const requests = new Map<string, Set<string>>()
    const model: Model = {
      generate: async (context) => {
        const seen = requests.get(context.entry) ?? new Set<string>()
        seen.add(context.request)
        requests.set(context.entry, seen)
        const results = context.messages.filter((message) => message.role === "tool").length
        if (context.entry === "root" && results === 0) return ScriptedModel.call("middle", {})
        if (context.entry === "middle" && results === 0) return ScriptedModel.call("leaf", {})
        return ScriptedModel.say(`${context.entry}:done`)
      },
    }
    const choose = (): Model => model
    const failed = new Machine({ memory, heads, executors: [new ModelExecutor(choose)] })
    failed.start(exportBundle(source, root), memory.append(encodeJson({}), []))
    await assert.rejects(failed.run(cut), new RegExp(`exceeded ${cut} processor steps`))

    const restoredHead = heads.read()
    assert.ok(restoredHead !== undefined)
    assert.equal(restoredHead.toString(), failed.head.toString())
    new Processor(memory).registers(restoredHead)

    const restored = new Machine({ memory, heads, executors: [new ModelExecutor(choose)] })
    restored.start()
    await restored.run(8)
    assert.equal(restored.terminal, true)
    assert.equal(text(restored.compile()), "root:done")
    for (const identities of requests.values()) assert.equal(identities.size, 1)
  }
})

test("selected head compare-and-swap has one winner across adapters", () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-head-"))
  try {
    const first = new FileHead(directory)
    const second = new FileHead(directory)
    const a = new Block(bytes("a"), []).address
    const b = new Block(bytes("b"), []).address
    const c = new Block(bytes("c"), []).address

    assert.equal(first.compareExchange(undefined, a), true)
    assert.equal(second.compareExchange(undefined, b), false)
    assert.equal(second.read()?.toString(), a.toString())
    assert.equal(second.compareExchange(a, b), true)
    assert.equal(second.compareExchange(b, b), true)
    assert.equal(first.compareExchange(a, c), false)
    assert.equal(first.read()?.toString(), b.toString())
    assert.equal(new FileHead(directory).read()?.toString(), b.toString())
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("Machine rejects a stale selected-head owner", () => {
  const source = volatileMemory()
  const root = descriptor(source, "root")
  const memory = volatileMemory()
  const heads = new VolatileHead()
  const first = new Machine({ memory, heads, executors: [new ModelExecutor(() => new ScriptedModel([]))] })
  first.start(exportBundle(source, root), memory.append(encodeJson({}), []))
  const second = new Machine({ memory, heads, executors: [new ModelExecutor(() => new ScriptedModel([]))] })
  second.start()

  first.input([{ kind: "text", text: "first" }])
  assert.throws(() => second.input([{ kind: "text", text: "second" }]), /changed concurrently/)
})

test("an external effect receives the stable request and can deduplicate replay", async () => {
  const completed = new Map<string, readonly ComputerEvent[]>()
  let effects = 0
  const computer: Computer = {
    spawn: async (launch) => {
      let events = completed.get(launch.request)
      if (events === undefined) {
        effects += 1
        events = Object.freeze([{ kind: "exit", code: 0, signal: null }])
        completed.set(launch.request, events)
      }
      return {
        write: (bytes) => Promise.resolve(bytes.length),
        close: () => Promise.resolve(),
        events: () => (async function* () { yield* events })(),
        stop: async () => undefined,
      }
    },
  }
  const tools = new ComputerTools(computer, 1_000)
  const spawn = tools.tools.find((tool) => tool.definition.name === "spawn")
  assert.ok(spawn !== undefined)
  const memory = volatileMemory()
  const argument = memory.append(encodeJson({ command: "effect", waitMs: 1_000 }), [])
  const invocation = { request: Address.parse("a".repeat(64)), slot: 0, tool: new Block(bytes("spawn"), []).address, argument }

  assert.equal((await spawn.execute(memory, invocation)).toString(), (await spawn.execute(memory, invocation)).toString())
  assert.equal(effects, 1)
  await tools.shutdown()
})

test("an unresolved invocation cannot disappear when its handler is absent after restart", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const tool: Tool = {
    definition: { name: "external", description: "external", parameters: schema },
    encode: (standing, _context, args) => standing.append(encodeJson(args), []),
    project: (argument) => decodeArgument(argument, "external"),
    execute: (_standing, invocation) => Promise.resolve(invocation.argument),
  }
  const connected = new Processor(memory, [tool])
  const origin = connected.origin(root, memory.append(encodeJson({}), []))
  const head = connected.step(connected.state(origin), ScriptedModel.call("external", {}))

  assert.equal(connected.state(head).status, "waiting")
  assert.throws(() => new Processor(memory).state(head), /neither a connected handler nor a selected context frame/)
})

test("completed tool history does not require its former handler", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const definition = { name: "external", description: "external", parameters: schema }
  const tool: Tool = {
    definition,
    encode: (standing, _context, args) => standing.append(encodeJson(args), []),
    project: (argument) => decodeArgument(argument, "external"),
    execute: (_standing, invocation) => Promise.resolve(invocation.argument),
  }
  const connected = new Processor(memory, [tool])
  const origin = connected.origin(root, memory.append(encodeJson({}), []))
  const request = connected.step(connected.state(origin), ScriptedModel.call("external", { value: 7 }))
  const waiting = connected.state(request)
  assert.equal(waiting.status, "waiting")
  const invocation = waiting.status === "waiting" ? waiting.tools[0] : undefined
  assert.ok(invocation !== undefined)
  const result = connected.resolve(request, invocation.request, invocation.slot, await invocation.execute(memory, invocation))

  const context = new Processor(memory).compile(result)
  const call = context.messages.find((message) => message.role === "assistant" && message.calls !== undefined)
  assert.equal(call?.role === "assistant" ? call.calls?.[0]?.tool : undefined, "call")
  assert.equal(context.addresses.includes(invocation.tool.toString()), true)
  assert.equal(context.addresses.includes(invocation.argument.toString()), true)
  assert.equal(context.messages.at(-1)?.role, "tool")
})

test("Tool Address owns an immutable definition snapshot", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const definition = { name: "external", description: "external", parameters: schema }
  const tool: Tool = {
    definition,
    encode: (standing, _context, args) => standing.append(encodeJson(args), []),
    project: (argument) => decodeArgument(argument, "external"),
    execute: (_standing, invocation) => Promise.resolve(invocation.argument),
  }
  const processor = new Processor(memory, [tool])
  const origin = processor.origin(root, memory.append(encodeJson({}), []))
  definition.name = "renamed"

  const context = processor.compile(origin)
  const exposed = context.tools.find((held) => held.name === "external")
  assert.ok(exposed !== undefined)
  assert.equal(Object.isFrozen(exposed), true)
  assert.equal(Object.isFrozen(exposed.parameters), true)
  assert.throws(() => processor.step(processor.state(origin), ScriptedModel.call("renamed", {})), /unknown tool/)
  assert.equal(processor.state(processor.step(processor.state(origin), ScriptedModel.call("external", {}))).status, "waiting")
})
