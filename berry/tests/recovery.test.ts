import { systemOf } from "../scripts/eval-value.ts"
import { resultMessages, pendingCalls } from "../scripts/eval-value.ts"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { FileHead } from "../adapters/storage/file-storage.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import type { Model } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { encodeJson } from "../utils/json.ts"
import type { Tool } from "../processor/invocation.ts"
import type { Computer, ComputerEvent } from "../world/computer.ts"
import { ComputerTools } from "../world/computer-tools.ts"

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const processorOptions = Object.freeze({ resultBytes: 1_000_000 })
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })

const descriptor = (memory: Memory, name: string, tools: readonly ReturnType<Memory["append"]>[] = []) => {
  const entry = memory.append(bytes(name), [])
  const edges = edgeSet([entry, ...tools])
  return memory.append(contextDescriptorData(
    { name, description: name, parameters: schema },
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
        const current = systemOf(context)
        const seen = requests.get(current) ?? new Set<string>()
        seen.add(context.request)
        requests.set(current, seen)
        if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
        const results = resultMessages(context).length
        if (current === "root" && results === 0) return ScriptedModel.call("middle", {})
        if (current === "middle" && results === 0) return ScriptedModel.call("leaf", {})
        return ScriptedModel.say(`${current}:done`)
      },
    }
    const choose = (): Model => model
    const failed = new Machine({ memory, heads, model: choose, resultBytes: processorOptions.resultBytes })
    await failed.start(exportBundle(source, root), memory.append(encodeJson({}), []))
    // The step cap ends the run as the clock's zero does: the head stands, nothing is thrown, the machine resumes later.
    await failed.run(cut)

    const restoredHead = heads.read()
    assert.ok(restoredHead !== undefined)
    assert.equal(restoredHead.toString(), failed.head.toString())
    new Processor(memory, processorOptions).registers(restoredHead)

    const restored = new Machine({ memory, heads, model: choose, resultBytes: processorOptions.resultBytes })
    await restored.start()
    await restored.run(8)
    assert.equal(restored.status, "terminal")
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

    assert.equal(first.read(), undefined)
    assert.equal(first.read(), undefined)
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

test("Machine rejects a stale selected-head owner", async () => {
  const source = volatileMemory()
  const root = descriptor(source, "root")
  const memory = volatileMemory()
  const heads = new VolatileHead()
  const first = new Machine({ memory, heads, model: () => new ScriptedModel([]), resultBytes: processorOptions.resultBytes })
  await first.start(exportBundle(source, root), memory.append(encodeJson({}), []))
  const second = new Machine({ memory, heads, model: () => new ScriptedModel([]), resultBytes: processorOptions.resultBytes })
  await second.start()

  await first.input([{ kind: "text", text: "first" }])
  await assert.rejects(async () => (await second.input([{ kind: "text", text: "second" }])), /changed concurrently/)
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
        cwd: "/",
        write: (bytes) => Promise.resolve(bytes.length),
        close: () => Promise.resolve(),
        events: () => (async function* () { yield* events })(),
        stop: async () => undefined,
        release: () => undefined,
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
  const tool: Tool = {
    definition: { name: "external", description: "external", parameters: schema },
    execute: (_standing, invocation) => Promise.resolve(invocation.argument),
  }
  const root = descriptor(memory, "root", [toolDefinitionAddress(memory, tool.definition)])
  const connected = new Processor(memory, { ...processorOptions, tools: [tool] })
  const origin = connected.origin(root, memory.append(encodeJson({}), []))
  const head = connected.step(connected.state(origin), ScriptedModel.call("external", {}))

  assert.equal(connected.state(head).status, "waiting")
  assert.throws(() => new Processor(memory, processorOptions).state(head), /neither a connected handler nor a selected context frame/)
})

test("a call to a tool of a connection that ended with the machine is answered at restart, and the line reads on", async () => {
  const memory = volatileMemory()
  const tool: Tool = {
    definition: { name: "browser_evaluate", description: "run script in the page", parameters: schema },
    execute: () => new Promise(() => {}),
  }
  const root = descriptor(memory, "root", [toolDefinitionAddress(memory, tool.definition)])
  // The machine that made the call: its connection stands, the call is pending when it stops.
  const connected = new Processor(memory, { ...processorOptions, tools: [tool] })
  const origin = connected.origin(root, memory.append(encodeJson({}), []))
  const stopped = connected.step(connected.state(origin), ScriptedModel.call("browser_evaluate", { script: "1" }))
  assert.equal(connected.state(stopped).status, "waiting")
  const heads = new VolatileHead()
  assert.ok(heads.compareExchange(undefined, stopped))
  // The machine born later: the connection is gone with the process, and no binding offers the tool.
  let generations = 0
  const traced: string[] = []
  // The machine is observed, as a composed one is: the answer's trace names the tool though nothing offers it.
  const machine = new Machine({ memory, heads, resultBytes: processorOptions.resultBytes, observe: event => { if (event.kind === "processor.result") traced.push(event.name) }, model: () => ({ generate: async () => { generations++; return ScriptedModel.say("connecting again") } }) })
  await machine.start()
  assert.equal(machine.status, "ready", "the restored line reads on: the call is answered, the model is asked next")
  const context = machine.compile()
  const answer = context.messages.at(-1)
  assert.equal(answer?.role, "tool", "the answer stands as the call's result")
  const words = JSON.stringify(answer?.content)
  assert.match(words, /browser_evaluate was not called: it belongs to a connection that ended when this machine stopped/)
  assert.match(words, /Make the connection again/)
  assert.equal(context.messages.filter(message => message.role === "assistant").length, 1, "the call itself stands in the window with its argument")
  assert.ok(!heads.read()!.equals(stopped), "the answer is on the record, the head moved past it")
  assert.deepEqual(traced, ["browser_evaluate"], "the trace names the tool off its definition block")
  await machine.run(2)
  assert.equal(generations, 1, "the model reads the loss and decides")
  await machine.stop()
  // Started once more, nothing is answered twice: the line already stands.
  const again = new Machine({ memory, heads, resultBytes: processorOptions.resultBytes, model: () => ({ generate: async () => ScriptedModel.say("still") }) })
  const before = heads.read()!
  await again.start()
  assert.ok(heads.read()!.equals(before))
})

// Dev phone, 2026-09-24: the shell tool's description changed, and with it its address; a session held a pending
// call to the former `run`, and the index refused that session's held projection as "invalid context descriptor", so
// the machine could not start at all. A pending call's target is a descriptor only when it is one.
test("a session's pending call to a tool whose definition changed is an orphan the held projection keeps, never a refusal", () => {
  const memory = volatileMemory()
  const former: Tool = { definition: { name: "run", description: "Run one shell line.", parameters: schema }, execute: () => new Promise(() => {}) }
  const changed: Tool = { definition: { name: "run", description: "Run one shell line; the survey skips dot-entries.", parameters: schema }, execute: () => new Promise(() => {}) }
  const root = descriptor(memory, "root", [toolDefinitionAddress(memory, former.definition)])
  const task = descriptor(memory, "task", [toolDefinitionAddress(memory, former.definition)])
  const before = new Processor(memory, { ...processorOptions, tools: [former] })
  const origin = before.origin(root, memory.append(encodeJson({}), []))
  const session = before.origin(task, memory.append(encodeJson({}), []), origin)
  const launched = before.selectSession(origin, session)
  const pending = before.step(before.state(session), ScriptedModel.call("run", { line: "sleep 60" }))
  assert.equal(before.state(pending).status, "waiting")
  const selected = before.selectSession(launched, pending)
  const after = new Processor(memory, { ...processorOptions, tools: [changed] })
  // The first fold holds the session's projection; the second reads it held, with no fold of its output to vouch for it.
  assert.deepEqual(after.orphans(selected), [])
  assert.deepEqual(after.orphans(selected), [])
  assert.deepEqual(after.orphans(pending).map(orphan => orphan.name), ["run"], "the former call stands as an orphan recovery answers")
})

// The law since 2026-09-16: a completed call keeps its name from the definition the record holds, and the tool's
// address stays visible, so a call made through a connection that is gone reads as what it was.
test("completed tool history does not require its former handler", async () => {
  const memory = volatileMemory()
  const definition = { name: "external", description: "external", parameters: schema }
  const tool: Tool = {
    definition,
    execute: (_standing, invocation) => Promise.resolve(invocation.argument),
  }
  const root = descriptor(memory, "root", [toolDefinitionAddress(memory, definition)])
  const connected = new Processor(memory, { ...processorOptions, tools: [tool] })
  const origin = connected.origin(root, memory.append(encodeJson({}), []))
  const request = connected.step(connected.state(origin), ScriptedModel.call("external", { value: 7 }))
  const waiting = connected.state(request)
  assert.equal(waiting.status, "waiting")
  const invocation = waiting.status === "waiting" ? waiting.tools[0] : undefined
  assert.ok(invocation !== undefined)
  const result = connected.result(request, invocation.request, invocation.slot, await invocation.execute(memory, invocation))

  const context = new Processor(memory, processorOptions).compile(result)
  const call = context.messages.find((message) => message.role === "assistant" && message.calls !== undefined)
  assert.equal(call?.role === "assistant" ? call.calls?.[0]?.tool : undefined, "external", "the call is named from the definition the record holds")
  assert.equal(context.addresses.includes(invocation.tool.toString()), true)
  assert.equal(context.addresses.includes(invocation.argument.toString()), true)
  assert.equal(context.messages.at(-1)?.role, "tool")
})

test("Tool Address owns an immutable definition snapshot", () => {
  const memory = volatileMemory()
  const definition = { name: "external", description: "external", parameters: schema }
  const tool: Tool = {
    definition,
    execute: (_standing, invocation) => Promise.resolve(invocation.argument),
  }
  const root = descriptor(memory, "root", [toolDefinitionAddress(memory, definition)])
  const processor = new Processor(memory, { ...processorOptions, tools: [tool] })
  const origin = processor.origin(root, memory.append(encodeJson({}), []))
  definition.name = "renamed"

  const context = processor.compile(origin)
  const exposed = context.tools.find((held) => held.name === "external")
  assert.ok(exposed !== undefined)
  assert.equal(Object.isFrozen(exposed), true)
  assert.equal(Object.isFrozen(exposed.parameters), true)
  const rejected = processor.step(processor.state(origin), ScriptedModel.call("renamed", {}))
  assert.match(text(processor.compile(rejected)), /unknown tool: renamed/)
  assert.equal(processor.state(processor.step(processor.state(rejected), ScriptedModel.call("external", {}))).status, "waiting")
})
