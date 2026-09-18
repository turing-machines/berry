import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Composition } from "../composition/runtime.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { readContextDescriptor, routinesOf, toolDefinition } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { reference } from "../processor/references.ts"
import { readEvent } from "../processor/record.ts"
import { evalValue } from "../scripts/eval-value.ts"
import { decodeJson } from "../utils/json.ts"

test("acceptance is shared seed source; its clean frame reads addressed inputs and joins an ordinary result across cold replay", async () => {
  const source = readSource(new URL("../seed", import.meta.url).pathname)
  const memory = volatileMemory()
  const root = importBundle(memory, compileSeed(source, "chat", seedOffer(source)))
  const shell = readContextDescriptor(memory, root)
  // language is the chat's own; workflow is the task's, the program the chat launches for work.
  const taskProgram = readContextDescriptor(memory, routinesOf(memory, shell).find(address => readContextDescriptor(memory, address).name === "task")!)
  const routines = [...routinesOf(memory, shell), ...routinesOf(memory, taskProgram)]
  const reading = memory.get(shell.system)!.edges.find(address => readContextDescriptor(memory, address).name === "routine-work")!
  const focused = readContextDescriptor(memory, reading).tools
  for (const name of ["acceptance", "diagnose", "counterexample", "replan"]) {
    const address = focused.find(address => readContextDescriptor(memory, address).name === name)!
    assert.deepEqual(readContextDescriptor(memory, address).tools, [])
    for (const caller of ["language", "workflow"]) {
      const descriptor = readContextDescriptor(memory, routines.find(address => readContextDescriptor(memory, address).name === caller)!)
      assert.ok(memory.get(descriptor.system)!.edges.some(edge => edge.equals(reading)), `${caller} reads the same immutable routine interface`)
    }
  }
  const processor = new Processor(memory, { resultBytes: 8192 })
  const task = appendValue(memory, { request: "Every order ships separately" })
  const correction = appendValue(memory, "Use crates of capacity 12")
  const evidence = appendValue(memory, { check: "aggregate then round", passed: true })
  let caller = processor.origin(root, task)
  caller = processor.step(processor.state(caller), ScriptedModel.call("load", { from: reference(reading) }))
  const load = processor.state(caller).tools[0]!
  caller = processor.result(caller, load.request, load.slot, await load.execute(memory, load))
  caller = processor.input(caller, [{ kind: "text", text: "PRIVATE_CALLER_THOUGHT: all conditions hold." }, { kind: "data", address: correction, mediaType: "application/json" }, { kind: "data", address: evidence, mediaType: "application/json" }])
  caller = processor.step(processor.state(caller), ScriptedModel.call("acceptance", { task: reference(task), corrections: [reference(correction)], evidence: [reference(evidence)] }))
  const child = processor.state(caller).children[0]!.head
  const context = processor.compile(child)
  assert.doesNotMatch(JSON.stringify(context), /PRIVATE_CALLER_THOUGHT/)
  assert.deepEqual(context.tools.map(tool => tool.name), ["load", "store", "history", "diff", "referrers", "call"])
  for (const address of [task, correction, evidence]) assert.ok(context.addresses.includes(address.toString()))
  const refused = processor.step(processor.state(child), ScriptedModel.call("exec", { command: "true" }))
  assert.equal(readEvent(memory, refused).kind, "rejection", "the review has no implicit computer capability")
  const review = { task: reference(task), criteria: [{ condition: "Each order uses its own crates of capacity 12", check: "Round each order before summing", evidence: [reference(evidence)], status: "unverified", gap: "Aggregate rounding does not test separate orders" }], next_check: "Use two orders smaller than a crate whose sum exceeds a crate" }
  const returned = processor.step(processor.state(child), ScriptedModel.say(JSON.stringify(review)))
  const joined = processor.join(processor.select(caller, returned), returned)
  assert.notEqual(processor.status(joined), "terminal", "a review does not finish its caller")
  const cold = volatileMemory()
  importBundle(cold, exportBundle(memory, joined))
  const event = readEvent(cold, returned)
  assert.ok(event.kind === "return")
  assert.deepEqual(evalValue(cold, event.value), review)
  const restored = new Processor(cold, { resultBytes: 8192 }).compile(joined)
  assert.ok(restored.addresses.includes(event.value.toString()))
  for (const address of [task, correction, evidence]) assert.ok(cold.get(address) !== undefined)
})

test("production Composition boots the complete shell seed and shared routine teaching", async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-production-seed-"))
  const composition = new Composition({ environment: { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_COMPUTER_UNSAFE: "1", BERRY_MODEL: "minimax-m3", OPENROUTER_API_KEY: "fixture", SERPER_API_KEY: "", LOG: "off" }, argument: "Complete the original fixture task" })
  await composition.ready
  try {
    const context = composition.world.compile()
    const source = readSource(new URL("../seed", import.meta.url).pathname)
    assert.match(context.system, /available skills/)
    assert.doesNotMatch(context.system, /# focused routines/)
    for (const name of ["language", "build", "task", "send"]) assert.ok(context.tools.some(tool => tool.name === name), name)
    for (const name of ["compact-summary", "compact-fold", "attention", "speaking"]) assert.ok(!context.tools.some(tool => tool.name === name), `${name} is the machine's own: the window's pressure calls it, never the model`)
    assert.ok(!context.tools.some(tool => tool.name === "workflow"), "work is a task's: the chat launches tasks and runs no workflow of its own")
    for (const name of ["acceptance", "diagnose", "counterexample", "replan", "exec", "read_file", "write_file", "edit_file"]) assert.ok(!context.tools.some(tool => tool.name === name), `${name} is deferred`)
    const restored = volatileMemory()
    const head = importBundle(restored, composition.world.export())
    const origin = readEvent(restored, head)
    assert.ok(origin.kind === "origin")
    assert.equal(readContextDescriptor(restored, origin.target).name, "chat")
    const system = restored.get(readContextDescriptor(restored, origin.target).system)!
    assert.equal(system.edges.length, 10, "eight skills and the two summary routines the machine launches; the task and the fold stand among the tools")
    for (const address of system.edges) {
      const descriptor = readContextDescriptor(restored, address)
      assert.ok(source.has(descriptor.name))
      assert.ok(context.system.includes(`sha256:${String(address).slice(0, 12)}`))
    }
    const computer = system.edges.find(address => readContextDescriptor(restored, address).name === "computer-work")!
    const screen = system.edges.find(address => readContextDescriptor(restored, address).name === "screen-work")!
    const browser = system.edges.find(address => readContextDescriptor(restored, address).name === "browser-work")!
    const exports = readContextDescriptor(restored, computer).tools
    const bindings = exports.map(address => ({ definition: toolDefinition(decodeJson(restored.get(address)!.data()), "computer tool"), execute: async () => { throw new Error("fixture must not execute the host") } }))
    const browserBindings = readContextDescriptor(restored, browser).tools.map(address => ({ definition: toolDefinition(decodeJson(restored.get(address)!.data()), "browser tool"), execute: async () => { throw new Error("fixture must not execute the browser") } }))
    assert.deepEqual(browserBindings.map(binding => binding.definition.name).sort(), ["browser", "mcp", "read_file"])
    assert.deepEqual(readContextDescriptor(restored, screen).tools, [])
    const processor = new Processor(restored, { resultBytes: 16_384, tools: [...bindings, ...browserBindings.filter(binding => !bindings.some(existing => existing.definition.name === binding.definition.name))] })
    const requested = processor.step(processor.state(head), ScriptedModel.call("load", { from: reference(computer) }))
    const load = processor.state(requested).tools[0]!
    const loaded = processor.result(requested, load.request, load.slot, await load.execute(restored, load))
    for (const binding of bindings) assert.ok(processor.compile(loaded).tools.some(tool => tool.name === binding.definition.name), `${binding.definition.name} fits the production descriptor read budget`)
    let current = loaded
    for (const reading of [screen, browser]) {
      assert.ok(!processor.compile(current).tools.some(tool => tool.name === "browser"), "computer and screen reads do not offer browser control")
      const requested = processor.step(processor.state(current), ScriptedModel.call("load", { from: reference(reading) }))
      const load = processor.state(requested).tools[0]!
      current = processor.result(requested, load.request, load.slot, await load.execute(restored, load))
      assert.equal(processor.state(current).children.length, 0, "reading instructions opens no child computation")
    }
    assert.ok(processor.compile(current).tools.some(tool => tool.name === "browser"), "browser-work offers browser control within the production read budget")
  } finally {
    await composition.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})
