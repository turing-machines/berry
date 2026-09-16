import assert from "node:assert/strict"
import test from "node:test"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendContent, appendEvent, readEvent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"
import type { Address } from "../memory/address.ts"
import { BudgetExhausted, SpendMeter } from "../composition/meter.ts"
import type { StatePage, UsagePage, WireConversation } from "../server/wire.ts"

const catalog = ModelCatalog.fromText(`providers:
  openrouter:
    protocol: openrouter
    auth_env: OPENROUTER_API_KEY
models:
  priced:
    provider: openrouter
    wire: vendor/priced
    modalities: {input: [text], output: [text]}
    max_output: 1024
    price: {input: 1.00, cached: 0.10, output: 4.00}
  flat:
    provider: openrouter
    wire: vendor/flat
    modalities: {input: [text], output: [text]}
    max_output: 1024
    price: {input: 2.00, output: 2.00}
  free:
    provider: openrouter
    wire: vendor/free
    modalities: {input: [text], output: [text]}
    max_output: 1024
`)

test("a generation is priced by the catalog row its usage names: the cached prefix at the cached rate, the rest at the input rate, output at its own", () => {
  const meter = new SpendMeter(catalog)
  assert.equal(meter.price({ input: 1_000_000, output: 500_000, cached: 400_000, model: "vendor/priced" }), 0.6 + 0.04 + 2)
  assert.equal(meter.price({ input: 100, output: 100, cached: 1_000, model: "vendor/priced" }), (100 * 0.1 + 100 * 4) / 1_000_000, "a cached count above the input is the input")
  assert.equal(meter.price({ input: 500_000, output: 500_000, cached: 250_000, model: "vendor/flat" }), 2, "no cached rate: the cached prefix at the input rate")
  assert.equal(meter.price({ input: 1, output: 1, model: "vendor/free" }), undefined, "a row without a price prices nothing")
  assert.equal(meter.price({ input: 1, output: 1, model: "vendor/unknown" }), undefined)
  assert.equal(meter.price({ input: 1, output: 1 }), undefined, "a usage that names no model is unpriced")
})

test("the meter folds usage by model, names the unpriced generations, and stands as the budget's wall", () => {
  const meter = new SpendMeter(catalog, 3)
  meter.admit()
  meter.add({ input: 1_000_000, output: 250_000, model: "vendor/priced" })
  meter.add({ input: 10, output: 10, reasoning: 5, model: "vendor/free" })
  meter.add({ input: 0, output: 250_000, model: "vendor/flat" })
  const page = meter.page()
  assert.equal(page.spentUsd, 2.5)
  assert.equal(page.budgetUsd, 3)
  assert.equal(page.generations, 3)
  assert.equal(page.unpriced, 1)
  assert.deepEqual(page.tokens, { input: 1_000_010, output: 500_010, cached: 0, reasoning: 5 })
  assert.deepEqual(Object.keys(page.models).sort(), ["vendor/flat", "vendor/free", "vendor/priced"])
  assert.deepEqual(page.models["vendor/free"], { usd: 0, tokens: { input: 10, output: 10, cached: 0, reasoning: 5 }, generations: 1, unpriced: 1 })
  meter.admit()
  meter.add({ input: 0, output: 250_000, model: "vendor/flat" })
  assert.throws(() => meter.admit(), (error: unknown) => error instanceof BudgetExhausted && /budget of \$3\.00 is used up: \$3\.00 spent\. Raise BERRY_BUDGET_USD/.test(error.message))
  assert.throws(() => new SpendMeter(catalog, -1), /non-negative/)
  assert.throws(() => new SpendMeter(catalog, Number.NaN), /non-negative/)
  assert.equal(new SpendMeter(catalog).page().budgetUsd, undefined, "no budget, no wall")
})

test("the record is the meter's source: seeding folds every generation on the line once, across frames, and never twice", () => {
  const memory = volatileMemory()
  const empty = appendValue(memory, {})
  const origin = appendEvent(memory, { kind: "origin", target: empty, argument: empty })
  const priced = { input: 1_000_000, output: 0, model: "vendor/priced" }
  const tool = appendValue(memory, { name: "child", description: "a frame", parameters: { type: "object" } })
  // The parent's line: a call, the frame it opened selected at its returned head, the result; a child frame's own
  // line runs from the frame event to its return, off the parent's predecessor chain.
  const call = appendEvent(memory, { kind: "output", predecessor: origin, items: [{ kind: "invoke", tool, argument: empty }], usage: priced })
  const frame = appendEvent(memory, { kind: "frame", request: call, slot: 0 })
  const inner = appendEvent(memory, { kind: "return", predecessor: frame, value: appendContent(memory, [{ kind: "text", text: "child" }]), usage: priced })
  const selected = appendEvent(memory, { kind: "selection", predecessor: call, head: inner })
  const result = appendEvent(memory, { kind: "result", predecessor: selected, request: call, slot: 0, value: readEvent(memory, inner).kind === "return" ? (readEvent(memory, inner) as { value: Address }).value : empty })
  const refused = appendEvent(memory, { kind: "rejection", predecessor: result, reason: "no such tool", usage: priced })
  const head = appendEvent(memory, { kind: "return", predecessor: refused, value: appendContent(memory, [{ kind: "text", text: "done" }]), usage: priced })
  assert.deepEqual((readEvent(memory, head) as { usage?: unknown }).usage, priced, "the record carries the model's wire with the count, so the meter can price it after a restart")
  const meter = new SpendMeter(catalog)
  meter.seed(memory, [head])
  assert.equal(meter.page().spentUsd, 4, "the call, the frame's return, the rejection and the return: each once")
  meter.seed(memory, [head, inner])
  assert.equal(meter.page().spentUsd, 4, "a line folded again adds nothing")
  meter.add(priced, head)
  assert.equal(meter.page().generations, 4, "a generation the record already holds is not counted a second time")
})

test("the transport serves the machine's spend at /usage, and a machine without a meter says so", async t => {
  const memory = volatileMemory()
  const instructions = memory.append(new TextEncoder().encode("You are Berry."), [])
  const target = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [instructions])
  const meter = new SpendMeter(catalog, 1)
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 8192, model: () => ({ generate: async () => {
    meter.admit()
    const usage = { input: 100_000, output: 100_000, cached: 50_000, model: "vendor/priced" }
    meter.add(usage)
    return { items: [{ kind: "text" as const, text: "Hello." }], finishReason: "stop" as const, usage }
  } }) })
  await machine.start(exportBundle(memory, target), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 4 })
  const unmetered = new BerryServer({ world })
  const server = new BerryServer({ world, usage: () => meter.page() })
  t.after(async () => { await server.close(); await unmetered.close(); await world.shutdown() })
  await server.listen(0)
  await unmetered.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const state = async () => (await (await fetch(`${base}/state`)).json()) as StatePage
  const settled = async () => { for (let n = 0; n < 200; n++) { if (!(await state()).busy) return; await new Promise(resolve => setTimeout(resolve, 10)) } throw new Error("the machine did not settle") }
  await settled()
  const absent = await fetch(`http://127.0.0.1:${unmetered.address()!.port}/usage`)
  assert.equal(absent.status, 404)
  assert.equal(((await absent.json()) as { fault: { code: string } }).fault.code, "usage_absent")
  const before = (await (await fetch(`${base}/usage`)).json()) as UsagePage
  assert.equal(before.spentUsd, 0)
  assert.equal(before.budgetUsd, 1)
  const sent = await fetch(`${base}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: "Hi" }] }) })
  assert.equal(sent.status, 202)
  await settled()
  const after = (await (await fetch(`${base}/usage`)).json()) as UsagePage
  assert.equal(after.generations, 1)
  assert.equal(after.spentUsd, (50_000 * 1 + 50_000 * 0.1 + 100_000 * 4) / 1_000_000)
  assert.deepEqual(after.tokens, { input: 100_000, output: 100_000, cached: 50_000, reasoning: 0 })
  const conversation = (await (await fetch(`${base}/conversation`)).json()) as WireConversation
  assert.equal(conversation.messages.at(-1)?.role, "assistant", "the priced generation is the reply the feed shows")
})
