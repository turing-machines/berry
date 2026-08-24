import assert from "node:assert/strict"
import { test } from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { Machine, VolatileRoot } from "../machine.ts"
import type { Completion, Content } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import type { Json } from "../memory/codec.ts"
import { Memory } from "../memory/memory.ts"
import { Tree } from "../memory/tree.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import { World } from "../world/port.ts"
import type { Tool } from "../world/tool.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

class Echo implements Tool {
  readonly definition: ToolDefinition = { name: "echo", description: "Return the input.", parameters: { type: "object" } }

  invoke(args: Json): Promise<Content> {
    return Promise.resolve([{ kind: "json", value: { ok: true, args } }])
  }
}

class ParallelProbe implements Tool {
  readonly definition: ToolDefinition
  readonly #arrivals: string[]
  readonly #barrier: Promise<void>
  readonly #open: () => void

  constructor(name: string, arrivals: string[], barrier: Promise<void>, open: () => void) {
    this.definition = { name, description: `Return ${name}.`, parameters: { type: "object" } }
    this.#arrivals = arrivals
    this.#barrier = barrier
    this.#open = open
  }

  async invoke(): Promise<Content> {
    this.#arrivals.push(this.definition.name)
    if (this.#arrivals.length === 2) this.#open()
    await this.#barrier
    return [{ kind: "json", value: { ok: true, name: this.definition.name } }]
  }
}

class IgnoringModel implements Model {
  readonly entered: Promise<void>
  #enter: (() => void) | undefined
  #calls = 0

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  complete(_context: Context): Promise<Completion> {
    this.#calls += 1
    if (this.#calls === 1) {
      this.#enter?.()
      return new Promise(() => undefined)
    }
    return Promise.resolve(ScriptedModel.say("latest"))
  }
}

test("a new machine needs neither a Bundle nor system.md", () => {
  const memory = Memory.volatile()
  const machine = new Machine({ memory, model: new ScriptedModel([]), tools: new Tools([]), root: new VolatileRoot() })
  machine.start()
  const emptyContext = machine.context()
  assert.deepEqual(memory.read(emptyContext.system.address)?.content, [])

  const source = Memory.volatile()
  const note = source.append(BlockDraft.data([{ kind: "text", text: "note" }], "world"))
  const namespace = new Tree([{ label: "note.md", address: note }]).write(source)
  const seededMemory = Memory.volatile()
  const seeded = new Machine({ memory: seededMemory, model: new ScriptedModel([]), tools: new Tools([]), root: new VolatileRoot() })
  seeded.start(Bundle.capture(source, [namespace]))
  const seededContext = seeded.context()
  assert.deepEqual(seededMemory.read(seededContext.system.address)?.content, [])
  assert.match(seededContext.system.text, /note\.md/)
})

test("start installs one Bundle and records the first system and input in one lineage", async () => {
  const memory = Memory.volatile()
  const model = new ScriptedModel([ScriptedModel.say("answer")])
  const machine = new Machine({ memory, model, tools: new Tools([]), root: new VolatileRoot() })
  const namespace = NamespaceFixture.create(Memory.volatile(), "first system")
  assert.equal(memory.has(namespace.namespace), false)
  assert.equal(memory.has(namespace.system), false)
  const registers = machine.start(namespace.bundle())
  const input = machine.input([{ kind: "text", text: "question" }])
  assert.notEqual(registers.tag.value, namespace.system.value)
  assert.notEqual(registers.tag.value, namespace.namespace.value)
  assert.equal(memory.has(namespace.namespace), true)
  assert.equal(memory.read(namespace.system)?.content[0]?.kind, "text")
  const tag = memory.read(registers.tag)
  const configuration = tag?.body.kind === "data" ? tag.body.content.find((part) => part.kind === "json") : undefined
  assert.ok(configuration?.kind === "json" && typeof configuration.value === "object" && configuration.value !== null && !Array.isArray(configuration.value))
  assert.deepEqual(Object.keys(configuration.value).sort(), ["model", "namespace", "system", "tools"])
  assert.equal(memory.read(input)?.body.kind, "input")
  const result = await machine.run(1)
  assert.equal(result.halted, true)
  assert.equal(model.contexts[0]?.messages[0]?.role, "user")
  assert.match(model.contexts[0]?.system.text ?? "", /first system/)
  assert.match(model.contexts[0]?.system.text ?? "", /namespace #[0-9a-f]+/)
  assert.match(model.contexts[0]?.system.text ?? "", /system\.md #[0-9a-f]+/)
})

test("an external tool request consumes one model step", async () => {
  const memory = Memory.volatile()
  const model = new ScriptedModel([ScriptedModel.call("echo", { value: 7 }), ScriptedModel.say("done")])
  const machine = new Machine({ memory, model, tools: new Tools([new Echo()]), root: new VolatileRoot() })
  const namespace = NamespaceFixture.create(Memory.volatile(), "system")
  machine.start(namespace.bundle(), [{ kind: "text", text: "go" }])
  const result = await machine.run(2)
  assert.equal(result.steps, 2)
  assert.equal(result.halted, true)
  assert.equal(memory.read(result.head)?.body.kind, "output")
  assert.equal(model.contexts.length, 2)
})

test("outside tools in one bundle run concurrently and commit by slot", { timeout: 1_000 }, async () => {
  const arrivals: string[] = []
  let open = (): void => undefined
  const barrier = new Promise<void>((resolve) => { open = resolve })
  const tools = new Tools([
    new ParallelProbe("one", arrivals, barrier, open),
    new ParallelProbe("two", arrivals, barrier, open),
  ])
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "one", args: {} }, { tool: "two", args: {} }),
    ScriptedModel.say("done"),
  ])
  const memory = Memory.volatile()
  const machine = new Machine({ memory, model, tools, root: new VolatileRoot() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const result = await machine.run(2)

  assert.equal(result.halted, true)
  assert.deepEqual(arrivals.sort(), ["one", "two"])
  const answered = model.contexts[1]?.messages.filter((message) => message.role === "tool") ?? []
  assert.deepEqual(answered.map((message) => message.blocks.find((block) => block.type === "tool_result")?.tool_use_id.endsWith(":1") === true ? 1 : 0), [0, 1])
  const firstAnswer = answered[0]?.blocks.find((block) => block.type === "tool_result")
  const secondAnswer = answered[1]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(firstAnswer?.type === "tool_result" && secondAnswer?.type === "tool_result")
  assert.match(firstAnswer.content, /"name":"one"/)
  assert.match(secondAnswer.content, /"name":"two"/)
})

test("one bundle may mix a language instruction with an outside tool", async () => {
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "store", args: { text: "kept" } }, { tool: "echo", args: { value: 7 } }),
    ScriptedModel.say("done"),
  ])
  const memory = Memory.volatile()
  const machine = new Machine({ memory, model, tools: new Tools([new Echo()]), root: new VolatileRoot() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  await machine.run(2)

  const answered = model.contexts[1]?.messages.filter((message) => message.role === "tool") ?? []
  assert.equal(answered.length, 2)
  const stored = answered[0]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(stored?.type === "tool_result")
  assert.match(stored.content, /stored #[0-9a-f]{12}/)
  assert.doesNotMatch(stored.content, /kept/)
  const echoed = answered[1]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(echoed?.type === "tool_result")
  assert.match(echoed.content, /"value":7/)
})

test("a recorded bundle has one terminal per slot — one invalid operand cannot erase a sibling", async () => {
  const model = new ScriptedModel([
    ScriptedModel.bundle(
      { tool: "store", args: { text: "kept" } },
      { tool: "store", args: { text: "guessed #aaaaaaaaaaaa" } },
    ),
    ScriptedModel.say("done"),
  ])
  const memory = Memory.volatile()
  const machine = new Machine({ memory, model, tools: new Tools([]), root: new VolatileRoot() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const result = await machine.run(2)

  assert.equal(result.halted, true)
  const answered = model.contexts[1]?.messages.filter((message) => message.role === "tool") ?? []
  assert.equal(answered.length, 2)
  const first = answered[0]?.blocks.find((block) => block.type === "tool_result")
  const second = answered[1]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(first?.type === "tool_result" && second?.type === "tool_result")
  assert.equal(first.tool_use_id.endsWith(":0"), true)
  assert.match(first.content, /stored #[0-9a-f]{12}/)
  assert.equal(second.tool_use_id.endsWith(":1"), true)
  assert.match(second.content, /address_not_found/)
})

test("a durable root restores the entire register file without hidden state", async () => {
  const memory = Memory.volatile()
  const root = new VolatileRoot()
  const first = new Machine({ memory, model: new ScriptedModel([ScriptedModel.say("done")]), tools: new Tools([]), root })
  const namespace = NamespaceFixture.create(Memory.volatile(), "system")
  first.start(namespace.bundle(), [{ kind: "text", text: "go" }])
  await first.run(1)
  const standing = first.registers

  const second = new Machine({ memory, model: new ScriptedModel([]), tools: new Tools([]), root })
  assert.throws(() => second.start(namespace.bundle()), /restores from its committed root/)
  const restored = second.start()
  assert.equal(restored.head.value, standing.head.value)
  assert.equal(restored.base.value, standing.base.value)
  assert.equal(restored.tag.value, standing.tag.value)
  assert.equal(restored.frame?.value, standing.frame?.value)
})

test("restore refuses composition that differs from the root system", () => {
  const memory = Memory.volatile()
  const root = new VolatileRoot()
  const first = new Machine({ memory, model: new ScriptedModel([]), modelName: "one", tools: new Tools([]), root })
  const namespace = NamespaceFixture.create(Memory.volatile(), "system")
  first.start(namespace.bundle())
  const changed = new Machine({ memory, model: new ScriptedModel([]), modelName: "two", tools: new Tools([]), root })
  assert.throws(() => changed.start(), /requires model one/)
})

test("new input supersedes a model that ignores cancellation", async () => {
  const memory = Memory.volatile()
  const model = new IgnoringModel()
  const machine = new Machine({ memory, model, tools: new Tools([]), root: new VolatileRoot() })
  const namespace = NamespaceFixture.create(Memory.volatile(), "system")
  machine.start(namespace.bundle())
  const world = new World(machine)
  world.send([{ kind: "text", text: "old" }])
  await model.entered
  world.send([{ kind: "text", text: "new" }])
  for (let at = 0; at < 100 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(world.busy, false)
  const outputs = world.lineage().filter((block) => block.body.kind === "output")
  assert.equal(outputs.length, 1)
  assert.equal(outputs[0]?.content[0]?.kind === "text" ? outputs[0].content[0].text : undefined, "latest")
})
