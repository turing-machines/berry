import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { link } from "../link.ts"
import { Machine } from "../machine.ts"
import { Block } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { Processor } from "../processor/processor.ts"

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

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

test("Processor call derives a child frame and preserves tag", () => {
  const memory = volatileMemory()
  const childSystem = memory.append(bytes("CHILD"), [])
  const rootSystem = memory.append(bytes(`child=${childSystem}`), [childSystem])
  const processor = new Processor(memory)
  const boot = processor.boot(rootSystem)
  const input = processor.input(boot, [{ kind: "text", text: "run" }])
  const caller = processor.step(input, ScriptedModel.call("call", { system: childSystem.toString(), base: "head", argument: { job: "x" } }))
  const frame = processor.openFrames(caller)[0]

  assert.ok(frame !== undefined)
  const childRegisters = processor.registers(frame)
  assert.equal(childRegisters.tag.toString(), boot.toString())
  assert.equal(childRegisters.base.toString(), frame.toString())
  assert.deepEqual(processor.compile(frame).argument, { job: "x" })

  const returned = processor.step(frame, ScriptedModel.say("done"))
  const joined = processor.join(caller, returned)
  assert.equal(processor.openFrames(joined).length, 0)
  assert.match(processor.compile(joined).messages.at(-1)?.content ?? "", /done/)
})

test("Machine executes fanout concurrently and joins in request order", async () => {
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
  const childA = new ScriptedModel([ScriptedModel.say("A_DONE")])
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
  assert.equal(machine.compile().messages.at(-1)?.content, "ROOT_DONE")
  assert.match(machine.compile().messages.filter((message) => message.role === "tool")[0]?.content ?? "", /A_DONE/)
  assert.match(machine.compile().messages.filter((message) => message.role === "tool")[1]?.content ?? "", /B_DONE/)
})
