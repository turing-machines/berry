import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { VolatileStorage, volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { importBundle } from "../memory/bundle.ts"
import { Memory } from "../memory/memory.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { encodeJson } from "../processor/json.ts"
import type { Model } from "../processor/model.ts"
import { Processor, type ProcessorState } from "../processor/processor.ts"
import { appendEvent } from "../processor/record.ts"

const options = { resultBytes: 10_000 }
const bundle = compileSeed(readSource(new URL("./fixtures/fanout", import.meta.url).pathname), "main")
const snapshot = (state: ProcessorState) => ({
  status: state.status, length: state.historyLength,
  registers: Object.fromEntries(Object.entries(state.registers).map(([name, address]) => [name, address.toString()])),
  ...(state.status === "ready" ? { target: state.compiled.target.toString(), context: state.compiled.context } : {}),
  ...(state.status === "waiting" ? {
    children: state.children.map((child) => [child.request.toString(), child.slot, child.frame.toString(), child.head.toString()]),
    tools: state.tools.map((tool) => [tool.request.toString(), tool.slot, tool.tool.toString(), tool.argument.toString()]),
  } : {}),
})

test("indexed execution equals a fresh fold at every saved head and after rewinding", async () => {
  const memory = volatileMemory()
  const heads: Address[] = []
  const worker: Model = { generate: async (context) => context.messages.some((message) => message.role === "tool")
    ? ScriptedModel.call("return", { value: 1 })
    : ScriptedModel.call("store", { data: "01", edges: [] }) }
  const main: Model = { generate: async (context) => context.messages.some((message) => message.role === "tool")
    ? ScriptedModel.call("return", { value: "done" })
    : ScriptedModel.bundle(...Array.from({ length: 6 }, (_, index) => ({ tool: "worker", args: { id: String(index), n: index } }))) }
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, model: (target) => readContextDescriptor(memory, target).name === "worker" ? worker : main, observe: (event) => { if (event.kind === "machine.head") heads.push(Address.parse(event.after)) } })
  machine.start(bundle, memory.append(encodeJson({}), []))
  await machine.run(32)
  const indexed = new Processor(memory, options)
  for (const head of [...heads, ...heads.toReversed(), ...heads]) {
    const actual = snapshot(indexed.state(head))
    const cold = new Processor(memory, options)
    assert.deepEqual(actual, snapshot(cold.state(head)))
  }
})

test("a rejected suffix discards partial projections and cached prefix bytes are reverified", () => {
  const stored = new Map<string, Uint8Array>()
  const memory = new Memory({ read: (address) => stored.get(address.toString())?.slice(), write: (address, bytes) => { stored.set(address.toString(), bytes.slice()) } })
  const processor = new Processor(memory, options)
  const origin = processor.origin(importBundle(memory, bundle), memory.append(encodeJson({}), []))
  const initial = snapshot(processor.state(origin))
  const input = appendEvent(memory, { kind: "input", predecessor: origin, content: [] })
  const invalid = appendEvent(memory, { kind: "result", predecessor: input, request: origin, slot: 0, value: origin })
  assert.throws(() => processor.state(invalid), /result does not belong/)
  assert.deepEqual(snapshot(processor.state(origin)), initial)
  const original = stored.get(origin.toString())!
  const corrupt = original.slice()
  corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1
  stored.set(origin.toString(), corrupt)
  assert.throws(() => processor.state(input), /hash/)
  stored.set(origin.toString(), original)
  assert.deepEqual(snapshot(processor.state(origin)), initial)
  assert.equal(processor.state(input).historyLength, 2)
})

test("projection eviction preserves historical computations and index reads append no Blocks", () => {
  let appends = 0
  const stored = new Map<string, Uint8Array>()
  const memory = new Memory({ read: (address) => stored.get(address.toString())?.slice(), write: (address, bytes) => { stored.set(address.toString(), bytes.slice()) } }, (event) => { if (event.kind === "memory.append") appends += 1 })
  const processor = new Processor(memory, options)
  const target = importBundle(memory, bundle)
  const first = processor.origin(target, memory.append(encodeJson({ id: 0 }), []))
  const expected = snapshot(processor.state(first))
  for (let id = 1; id <= 4100; id++) {
    const origin = processor.origin(target, memory.append(encodeJson({ id }), []))
    processor.state(origin)
  }
  const before = appends
  assert.deepEqual(snapshot(processor.state(first)), expected)
  assert.equal(appends, before)
})

test("a new worker context does not reread its caller's thousand-event prefix", () => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), (event) => { if (event.kind === "memory.get") reads += 1 })
  const processor = new Processor(memory, options)
  let head = processor.origin(importBundle(memory, bundle), memory.append(encodeJson({}), []))
  for (let index = 0; index < 1000; index++) head = appendEvent(memory, { kind: "input", predecessor: head, content: [] })
  head = processor.step(processor.state(head), ScriptedModel.call("worker", { id: "isolated", n: 1 }))
  const waiting = processor.state(head)
  assert.ok(waiting.status === "waiting")
  const child = waiting.children[0]!.head
  reads = 0
  const ready = processor.state(child)
  assert.ok(ready.status === "ready")
  assert.ok(reads < 25, `worker context reread ${reads} Blocks`)
  assert.equal(ready.historyLength, 1002)
  assert.deepEqual(ready.compiled.context, processor.compile(child))
})
