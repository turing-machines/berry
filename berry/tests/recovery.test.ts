import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { FileHead } from "../adapters/file-storage.ts"
import { CommandModel } from "../adapters/command-model.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import type { Model } from "../processor/model.ts"
import { Processor } from "../processor/processor.ts"
import { encodeJson } from "../processor/json.ts"
import type { Computer, ComputerEvent } from "../world/computer.ts"

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })

const descriptor = (memory: Memory, name: string, tools: readonly ReturnType<Memory["append"]>[] = []) => {
  const system = memory.append(bytes(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: schema }, edges.findIndex((edge) => edge.equals(system))), edges)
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
        const seen = requests.get(context.system) ?? new Set<string>()
        seen.add(context.request)
        requests.set(context.system, seen)
        const results = context.messages.filter((message) => message.role === "tool").length
        if (context.system === "root" && results === 0) return ScriptedModel.call("middle", {})
        if (context.system === "middle" && results === 0) return ScriptedModel.call("leaf", {})
        return ScriptedModel.say(`${context.system}:done`)
      },
    }
    const choose = (): Model => model
    const failed = new Machine({ memory, heads, selectModel: choose })
    failed.start(exportBundle(source, root), memory.append(encodeJson({}), []))
    await assert.rejects(failed.run(cut), new RegExp(`exceeded ${cut} processor steps`))

    const restoredHead = heads.read()
    assert.ok(restoredHead !== undefined)
    assert.equal(restoredHead.toString(), failed.head.toString())
    new Processor(memory).registers(restoredHead)

    const restored = new Machine({ memory, heads, selectModel: choose })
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
  const first = new Machine({ memory, heads, selectModel: () => new ScriptedModel([]) })
  first.start(exportBundle(source, root), memory.append(encodeJson({}), []))
  const second = new Machine({ memory, heads, selectModel: () => new ScriptedModel([]) })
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
        events: () => (async function* () { yield* events })(),
        stop: async () => undefined,
      }
    },
  }
  const model = new CommandModel({ computer, timeoutMs: 1_000, maxOutputBytes: 1_000 })
  const context = {
    request: `${"a".repeat(64)}:0`,
    system: "command",
    argument: { address: "b".repeat(64), json: { command: "effect" } },
    messages: [],
    tools: [],
    addresses: [],
  } as const

  assert.deepEqual(await model.generate(context), await model.generate(context))
  assert.equal(effects, 1)
})
