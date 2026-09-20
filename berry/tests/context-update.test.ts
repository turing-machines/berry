import { SummaryCompaction } from "../processor/compaction.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Machine } from "../machine.ts"
import { Processor } from "../processor/processor.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { lastUsage } from "../processor/registers.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { FileStorage, FileHead } from "../adapters/storage/file-storage.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Conversation } from "../server/conversation.ts"
import { Composition } from "../composition/runtime.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { systemOf } from "../scripts/eval-value.ts"

const options = { resultBytes: 4096 }
function descriptor(memory: Memory, name: string, tools: readonly Address[] = []) {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name: name.replaceAll(" ", "_"), description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("context replacement survives cold reconstruction without changing history, identity, window or idle status", () => {
  const memory = volatileMemory(), processor = new Processor(memory, options)
  const oldTool = descriptor(memory, "old_tool"), newTool = descriptor(memory, "new_tool")
  const oldRoot = descriptor(memory, "Old instructions", [oldTool]), newRoot = descriptor(memory, "New instructions", [newTool])
  const origin = processor.origin(oldRoot, appendValue(memory, { pinned: true }))
  const input = processor.input(origin, [{ kind: "text", text: "Retained request" }])
  const answered = processor.step(processor.state(input), { ...ScriptedModel.say("Retained answer"), usage: { input: 100, output: 10 } })
  const previous = processor.setBase(answered, input)
  const before = processor.compile(previous)
  const selected = processor.context(previous, newRoot)
  assert.equal(processor.status(selected), "terminal")
  assert.equal(processor.context(selected, newRoot).toString(), selected.toString())
  assert.equal(processor.registers(selected).sessid.toString(), origin.toString())
  assert.equal(processor.registers(selected).base.toString(), input.toString())
  assert.equal(lastUsage(memory, selected), undefined)
  assert.equal(systemOf(processor.compile(previous)), "Old instructions")
  const updated = processor.compile(selected)
  assert.equal(systemOf(updated), "New instructions")
  assert.deepEqual(updated.messages, before.messages)
  assert.ok(updated.tools.some(tool => tool.name === "new_tool"))
  assert.ok(!updated.tools.some(tool => tool.name === "old_tool"))
  const view = (head: Address) => new Conversation({ head, read: address => memory.get(address) }).page().messages
  assert.deepEqual(view(selected), view(previous))
  const replay = volatileMemory(), restored = importBundle(replay, exportBundle(memory, selected))
  const cold = new Processor(replay, options)
  assert.deepEqual(cold.compile(restored), updated)
  assert.equal(cold.status(restored), "terminal")
  const resumed = cold.input(restored, [{ kind: "text", text: "Next request" }])
  assert.equal(cold.status(resumed), "ready")
  assert.equal(systemOf(cold.compile(resumed)), "New instructions")
})

test("an open invocation retains its target while the caller selects new instructions", () => {
  const memory = volatileMemory(), processor = new Processor(memory, options)
  const child = descriptor(memory, "Original child"), oldRoot = descriptor(memory, "Old caller", [child])
  const newRoot = descriptor(memory, "New caller")
  const origin = processor.origin(oldRoot, appendValue(memory, {}))
  const requested = processor.invoke(origin, child, appendValue(memory, { task: "Already admitted" }))
  const frame = processor.execution(requested).children[0]!
  const selected = processor.context(requested, newRoot)
  assert.deepEqual(processor.execution(selected).children, processor.execution(requested).children)
  assert.equal(systemOf(processor.compile(frame.head)), "Original child")
  assert.equal(systemOf(processor.compile(selected)), "New caller")
  const completed = processor.step(processor.state(frame.head), ScriptedModel.say("Child result"))
  const joined = processor.join(processor.select(selected, completed), completed)
  assert.equal(processor.execution(joined).children.length, 0)
  assert.equal(systemOf(processor.compile(joined)), "New caller")
  assert.match(JSON.stringify(processor.compile(joined).messages), /Child result/)
  const parked = processor.step(processor.state(joined), { items: [], finishReason: "yield" })
  const changed = processor.context(parked, oldRoot)
  assert.equal(processor.status(changed), "waiting")
})

test("context installation cannot cross an admitted generation", async () => {
  const memory = volatileMemory(), heads = new VolatileHead()
  const oldRoot = descriptor(memory, "Old"), newRoot = descriptor(memory, "New")
  let enter!: () => void, finish!: (value: ReturnType<typeof ScriptedModel.say>) => void
  const admitted = new Promise<void>(resolve => { enter = resolve })
  const machine = new Machine({ ...options, memory, heads, model: () => ({ generate: async () => {
    enter()
    return new Promise(resolve => { finish = resolve })
  } }) })
  await machine.start(exportBundle(memory, oldRoot), appendValue(memory, {}))
  const running = machine.run(2)
  await admitted
  await assert.rejects(async () => (await machine.updateContext(exportBundle(memory, newRoot))), /while the machine is running/)
  finish(ScriptedModel.say("Completed"))
  await running
  const previous = machine.head
  await machine.updateContext(exportBundle(memory, newRoot))
  assert.equal(machine.status, "terminal")
  assert.equal(readEvent(memory, machine.head).kind, "context")
  assert.notEqual(machine.head.toString(), previous.toString())
  await machine.stop()
  await machine.start()
  assert.equal(systemOf(machine.compile()), "New")
})

test("a changed or removed compactor can finish old maintenance after a cold boot without answering twice", async () => {
  for (const remove of [false, true]) {
    const memory = volatileMemory(), processor = new Processor(memory, options), heads = new VolatileHead()
    const compact = descriptor(memory, "Old compactor"), replacement = descriptor(memory, "New compactor")
    const oldRoot = descriptor(memory, "Old shell", [compact]), newRoot = descriptor(memory, "New shell", remove ? [] : [replacement])
    const origin = processor.origin(oldRoot, appendValue(memory, {}))
    const requested = processor.invoke(origin, compact, appendValue(memory, {}))
    const answered = processor.step(processor.state(requested), ScriptedModel.say("Already answered"))
    heads.compareExchange(undefined, answered)
    let generations = 0
    const machine = new Machine({ ...options, memory, heads,
      compactors: root => root.equals(oldRoot) ? [new SummaryCompaction(compact)] : remove ? [] : [new SummaryCompaction(replacement)],
      model: target => ({ generate: async () => {
        assert.ok(target.equals(compact), "only the already admitted compactor may run")
        generations++
        return ScriptedModel.say("Retained summary")
      } }),
    })
    await machine.start()
    await machine.updateContext(exportBundle(memory, newRoot))
    await machine.stop()
    await machine.start()
    await machine.run(3)
    assert.equal(generations, 1)
    assert.equal(machine.status, "terminal")
    assert.equal(systemOf(machine.compile()), "New shell")
    assert.match(JSON.stringify(machine.compile().messages), /Already answered/)
  }
})

test("Composition upgrades a persisted shell on ordinary boot and leaves an unchanged boot alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-context-")), state = join(root, "state"), workspace = join(root, "workspace")
  mkdirSync(workspace)
  writeFileSync(join(workspace, "retained.txt"), "Retained file")
  const memory = new Memory(new FileStorage(join(state, "blocks"))), heads = new FileHead(state)
  const machine = new Machine({ ...options, memory, heads, model: () => new ScriptedModel([ScriptedModel.say("Retained reply")]) })
  const initial = descriptor(memory, "Previous distribution shell")
  const sessid = (await machine.start(exportBundle(memory, initial), appendValue(memory, {}))).sessid
  await machine.run(2)
  const previous = machine.head
  await machine.stop()
  const environment = { BERRY_DIR: state, BERRY_WORKSPACE: workspace, BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" }
  const catalog = ModelCatalog.fromText("providers:\n  test: { protocol: openai, auth_env: UNUSED }\nmodels:\n  test: { provider: test, wire: test, max_output: 128 }\n")
  const runtimeOptions = { environment, catalog, models: { create: () => ({ generate: async () => { throw new Error("Boot must not call a model") } }) } }
  let runtime: Composition | undefined
  try {
    runtime = new Composition(runtimeOptions)
    await runtime.ready
    assert.equal(runtime.world.status, "terminal")
    assert.equal(runtime.world.execution(sessid)?.registers.sessid.toString(), sessid.toString())
    const head = runtime.world.head, generation = runtime.generation
    const event = runtime.world.trace().events.find(entry => entry.event.kind === "context")!.event
    assert.equal(event.kind, "context")
    assert.ok(event.kind === "context" && event.predecessor.equals(previous))
    assert.match(systemOf(runtime.world.compile()), /Files explicitly linked or attached in a routine's returned content are displayed/)
    assert.doesNotMatch(systemOf(runtime.world.compile()), /publish the full material/)
    assert.match(JSON.stringify(runtime.world.compile().messages), /Retained reply/)
    assert.equal(readFileSync(join(workspace, "retained.txt"), "utf8"), "Retained file")
    await runtime.shutdown()
    runtime = new Composition(runtimeOptions)
    await runtime.ready
    assert.equal(runtime.world.head.toString(), head.toString())
    assert.equal(runtime.generation, generation)
  } finally { await runtime?.shutdown(); rmSync(root, { recursive: true, force: true }) }
})
