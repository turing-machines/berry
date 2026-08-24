import assert from "node:assert/strict"
import { test } from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { Machine, VolatileRoot } from "../machine.ts"
import type { Completion, Content } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import type { Json } from "../memory/codec.ts"
import { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import type { Context } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import { World } from "../world/port.ts"
import type { Tool } from "../world/tool.ts"
import { Tools } from "../world/tool.ts"
import { ImageFixture } from "./image-fixture.ts"

class Echo implements Tool {
  readonly definition: ToolDefinition = { name: "echo", description: "Return the input.", parameters: { type: "object" } }

  invoke(args: Json): Promise<Content> {
    return Promise.resolve([{ kind: "json", value: { ok: true, args } }])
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
  const image = source.append(BlockDraft.data([
    { kind: "json", value: { image: { "note.md": note.value } } },
    { kind: "block", block: note },
  ], "world"))
  const seededMemory = Memory.volatile()
  const seeded = new Machine({ memory: seededMemory, model: new ScriptedModel([]), tools: new Tools([]), root: new VolatileRoot() })
  seeded.start(Bundle.capture(source, [image]))
  const seededContext = seeded.context()
  assert.deepEqual(seededMemory.read(seededContext.system.address)?.content, [])
  assert.match(seededContext.system.text, /note\.md/)
})

test("start installs one Bundle and records the first system and input in one lineage", async () => {
  const memory = Memory.volatile()
  const model = new ScriptedModel([ScriptedModel.say("answer")])
  const machine = new Machine({ memory, model, tools: new Tools([]), root: new VolatileRoot() })
  const image = ImageFixture.create(Memory.volatile(), "first system")
  assert.equal(memory.has(image.image), false)
  assert.equal(memory.has(image.system), false)
  const registers = machine.start(image.bundle())
  const input = machine.input([{ kind: "text", text: "question" }])
  assert.notEqual(registers.tag.value, image.system.value)
  assert.notEqual(registers.tag.value, image.image.value)
  assert.equal(memory.has(image.image), true)
  assert.equal(memory.read(image.system)?.content[0]?.kind, "text")
  assert.equal(memory.read(input)?.body.kind, "input")
  const result = await machine.run(1)
  assert.equal(result.halted, true)
  assert.equal(model.contexts[0]?.messages[0]?.role, "user")
  assert.match(model.contexts[0]?.system.text ?? "", /first system/)
  assert.match(model.contexts[0]?.system.text ?? "", /system\.md #[0-9a-f]+/)
})

test("an external tool request consumes one model step", async () => {
  const memory = Memory.volatile()
  const model = new ScriptedModel([ScriptedModel.call("echo", { value: 7 }), ScriptedModel.say("done")])
  const machine = new Machine({ memory, model, tools: new Tools([new Echo()]), root: new VolatileRoot() })
  const image = ImageFixture.create(Memory.volatile(), "system")
  machine.start(image.bundle(), [{ kind: "text", text: "go" }])
  const result = await machine.run(2)
  assert.equal(result.steps, 2)
  assert.equal(result.halted, true)
  assert.equal(memory.read(result.head)?.body.kind, "output")
  assert.equal(model.contexts.length, 2)
})

test("a durable root restores the entire register file without hidden state", async () => {
  const memory = Memory.volatile()
  const root = new VolatileRoot()
  const first = new Machine({ memory, model: new ScriptedModel([ScriptedModel.say("done")]), tools: new Tools([]), root })
  const image = ImageFixture.create(Memory.volatile(), "system")
  first.start(image.bundle(), [{ kind: "text", text: "go" }])
  await first.run(1)
  const standing = first.registers

  const second = new Machine({ memory, model: new ScriptedModel([]), tools: new Tools([]), root })
  assert.throws(() => second.start(image.bundle()), /restores from its committed root/)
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
  const image = ImageFixture.create(Memory.volatile(), "system")
  first.start(image.bundle())
  const changed = new Machine({ memory, model: new ScriptedModel([]), modelName: "two", tools: new Tools([]), root })
  assert.throws(() => changed.start(), /requires model one/)
})

test("new input supersedes a model that ignores cancellation", async () => {
  const memory = Memory.volatile()
  const model = new IgnoringModel()
  const machine = new Machine({ memory, model, tools: new Tools([]), root: new VolatileRoot() })
  const image = ImageFixture.create(Memory.volatile(), "system")
  machine.start(image.bundle())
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
