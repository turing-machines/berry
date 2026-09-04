import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { seed } from "../composition/seed.ts"
import { readSeedSource } from "../composition/source.ts"
import { link } from "../link.ts"
import { Machine } from "../machine.ts"
import { Block } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { Processor } from "../processor/processor.ts"
import type { Model } from "../processor/model.ts"

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const resultMessages = (context: Parameters<Model["generate"]>[0]) => context.messages.filter((message) => message.role === "tool")
const messageText = (message: Parameters<Model["generate"]>[0]["messages"][number] | undefined): string => message?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""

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

test("link resolves symbols before runtime and leaves only addresses", () => {
  const memory = volatileMemory()
  const root = link(memory, {
    root: "root",
    units: new Map([
      ["root", ["child=", { symbol: "child" }]],
      ["child", ["value"]],
    ]),
  })
  const block = memory.get(root)
  const child = block?.edges[0]

  assert.ok(block !== undefined && child !== undefined)
  assert.equal(new TextDecoder().decode(block.data()), `child=${child}`)
  assert.equal(new TextDecoder().decode(memory.get(child)?.data()), "value")
  assert.equal(closure(memory, root).length, 2)
})

test("the operating source frontend erases frontmatter and emits address catalogs", () => {
  const compiled = seed(readSeedSource(new URL("../seed", import.meta.url).pathname))
  const memory = volatileMemory()
  const root = importBundle(memory, compiled.bundle)
  const workflow = compiled.programs.get("workflow")
  const command = compiled.programs.get("command")

  assert.ok(workflow !== undefined && command !== undefined)
  const system = new TextDecoder().decode(memory.get(root)?.data())
  const entry = new TextDecoder().decode(memory.get(workflow)?.data())
  assert.match(system, new RegExp(`Programs:\\ncommand=${command} — Execute one host command`))
  assert.match(system, new RegExp(`workflow=${workflow} — Run the nested concurrent audit workflow`))
  assert.match(entry, /Imports:\nmanifest\.md=[0-9a-f]{64}\nreducer\.md=[0-9a-f]{64}\n/)
  assert.doesNotMatch(system, /description:|imports:/)
  assert.doesNotMatch(entry, /^---|description:|imports:/)
  assert.equal(closure(memory, root).length, 16)
})

test("Processor call derives a child frame and preserves tag", () => {
  const memory = volatileMemory()
  const childSystem = memory.append(bytes("CHILD"), [])
  const rootSystem = memory.append(bytes(`child=${childSystem}`), [childSystem])
  const processor = new Processor(memory)
  const boot = processor.boot(rootSystem)
  const input = processor.input(boot, [{ kind: "text", text: "run" }])
  const caller = processor.step(input, ScriptedModel.call("call", { system: childSystem.toString(), argument: { job: "x" } }))
  const frame = processor.openFrames(caller)[0]

  assert.ok(frame !== undefined)
  const childRegisters = processor.registers(frame)
  assert.equal(childRegisters.tag.toString(), boot.toString())
  assert.equal(childRegisters.base.toString(), frame.toString())
  assert.deepEqual(processor.compile(frame).argument, { job: "x" })

  const returned = processor.step(frame, ScriptedModel.say("done"))
  const joined = processor.join(caller, returned)
  assert.equal(processor.openFrames(joined).length, 0)
  const projected = processor.compile(joined).messages.at(-1)
  assert.equal(projected?.role, "tool")
  assert.equal(projected?.role === "tool" ? projected.value : undefined, returned.toString())
  assert.equal(messageText(projected), "done")
})

test("Processor refuses to join a stopped child with an open frame", () => {
  const memory = volatileMemory()
  const grandchild = memory.append(bytes("GRANDCHILD"), [])
  const child = memory.append(bytes(`grandchild=${grandchild}`), [grandchild])
  const root = memory.append(bytes(`child=${child}`), [child])
  const processor = new Processor(memory)
  const caller = processor.step(processor.boot(root), ScriptedModel.call("call", { system: child.toString() }))
  const childFrame = processor.openFrames(caller)[0]
  assert.ok(childFrame !== undefined)
  const childWaiting = processor.step(childFrame, ScriptedModel.call("call", { system: grandchild.toString() }))
  const childStopped = processor.step(childWaiting, ScriptedModel.say("too early"))

  assert.equal(processor.terminal(childStopped), false)
  assert.throws(() => processor.join(caller, childStopped), /not terminal/)
})

test("Machine records each arrival and resumes the model after the call batch", async () => {
  const source = volatileMemory()
  const root = link(source, {
    root: "root",
    units: new Map([
      ["root", ["a=", { symbol: "a" }, " b=", { symbol: "b" }]],
      ["a", ["A"]],
      ["b", ["B"]],
    ]),
  })
  const [a, b] = source.get(root)?.edges ?? []
  assert.ok(a !== undefined && b !== undefined)
  const rootModel = new ScriptedModel([
    ScriptedModel.bundle(
      { tool: "call", args: { system: a.toString(), base: "head" } },
      { tool: "call", args: { system: b.toString(), base: "head" } },
    ),
    ScriptedModel.say("ROOT_DONE"),
  ])
  const childA: Model = {
    generate: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return ScriptedModel.say("A_DONE")
    },
  }
  const childB = new ScriptedModel([ScriptedModel.say("B_DONE")])
  const machine = new Machine({
    memory: volatileMemory(),
    heads: new VolatileHead(),
    selectModel: (system) => system.equals(a) ? childA : system.equals(b) ? childB : rootModel,
  })
  const boot = machine.start(exportBundle(source, root)).tag
  machine.input([{ kind: "text", text: "run" }])
  const result = await machine.run(8)

  assert.equal(result.steps, 4)
  assert.equal(machine.terminal, true)
  assert.equal(machine.registers.tag.toString(), boot.toString())
  assert.equal(messageText(machine.compile().messages.at(-1)), "ROOT_DONE")
  const results = resultMessages(machine.compile())
  assert.match(messageText(results[0]), /B_DONE/)
  assert.match(messageText(results[1]), /A_DONE/)
  assert.equal(rootModel.contexts.length, 2)
  assert.equal(resultMessages(rootModel.contexts[1]!).length, 2)
})

test("Machine schedules only frames in the current computation segment", async () => {
  const source = volatileMemory()
  const root = link(source, {
    root: "root",
    units: new Map([
      ["root", ["middle=", { symbol: "middle" }]],
      ["middle", ["a=", { symbol: "a" }, " b=", { symbol: "b" }]],
      ["a", ["A"]],
      ["b", ["B"]],
    ]),
  })
  const middle = source.get(root)?.edges[0]
  const leaves = middle === undefined ? [] : source.get(middle)?.edges ?? []
  const [a, b] = leaves
  assert.ok(middle !== undefined && a !== undefined && b !== undefined)
  const selected = new Map<string, number>()
  const model: Model = {
    generate: async (context) => {
      const results = resultMessages(context).length
      if (context.system === "A") return ScriptedModel.say("A_DONE")
      if (context.system === "B") {
        await new Promise((resolve) => setTimeout(resolve, 10))
        return ScriptedModel.say("B_DONE")
      }
      if (context.system.includes("a=") && results === 0) {
        return ScriptedModel.bundle(
          { tool: "call", args: { system: a.toString(), base: "head" } },
          { tool: "call", args: { system: b.toString(), base: "head" } },
        )
      }
      if (context.system.includes("a=")) return ScriptedModel.say(results === 1 ? "MIDDLE_WAITING" : "MIDDLE_DONE")
      if (results === 0) return ScriptedModel.call("call", { system: middle.toString(), base: "head" })
      return ScriptedModel.say("ROOT_DONE")
    },
  }
  const machine = new Machine({
    memory: volatileMemory(),
    heads: new VolatileHead(),
    selectModel: (system) => {
      const key = system.toString()
      selected.set(key, (selected.get(key) ?? 0) + 1)
      return model
    },
  })
  machine.start(exportBundle(source, root))
  const result = await machine.run(12)

  assert.equal(machine.terminal, true)
  assert.equal(result.steps, 6)
  assert.equal(selected.get(root.toString()), 2)
  assert.equal(selected.get(middle.toString()), 2)
  assert.equal(selected.get(a.toString()), 1)
  assert.equal(selected.get(b.toString()), 1)
})
