import assert from "node:assert/strict"
import { test } from "node:test"
import OpenAI from "openai"
import { foldStream } from "../adapters/chat-wire.ts"
import { ChatModel, spendLimited } from "../adapters/chat-model.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import { Block, BlockDraft } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import { ModelCatalog } from "../model/catalog.ts"
import type { Model, ModelRequest, ModelResponse } from "../model/model.ts"
import { costOf } from "../processor/accounting.ts"
import { ProcessorFault } from "../processor/fault.ts"
import type { ToolDefinition } from "../processor/port.ts"
import { BerryServer } from "../server/server.ts"
import type { TracePage } from "../server/wire.ts"
import { DeadlineMonitor, ProgressMonitor, TokenMonitor } from "../world/monitor.ts"
import { World } from "../world/port.ts"
import { CapacityFault, ComputerSessions } from "../world/process.ts"
import type { Computer as ComputerPort, ComputerEvent, ComputerProcess } from "../world/computer.ts"
import type { Tool } from "../world/tool.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

const LIMITS = { contextWindow: 120_000, outputWindow: 4_000, zipper: 16_000 }

const usage = (total: number): NonNullable<ModelResponse["usage"]> => ({ inputTokens: total - 1, outputTokens: 1, totalTokens: total })
const withUsage = (response: ModelResponse, total: number): ModelResponse => ({ ...response, usage: usage(total) })

class Echo implements Tool {
  readonly definition: ToolDefinition = { name: "echo", description: "Return the input.", parameters: { type: "object", properties: { value: { type: "integer" } }, additionalProperties: false } }

  invoke(args: Json): Promise<Content> {
    return Promise.resolve([{ kind: "json", value: { ok: true, args } }])
  }
}

const blocksAt = (memory: ReturnType<typeof volatileMemory>, roots: readonly Address[]): readonly Block[] =>
  new Graph(memory).closure(roots).entries.filter((entry): entry is Block => entry instanceof Block)

const watchdogOf = (memory: ReturnType<typeof volatileMemory>, head: Address): Json | undefined => {
  const block = memory.get(head)
  if (block?.body.kind !== "output" || block.body.status !== "watchdog") return undefined
  const part = block.content[0]
  return part?.kind === "json" ? part.value : undefined
}

test("the usage vector records cache writes and the service tier and rejects an empty tier", () => {
  const memory = volatileMemory()
  const root = memory.append(BlockDraft.data([], "world"))
  const measured = { inputTokens: 40, outputTokens: 2, totalTokens: 42, cachedInputTokens: 30, cacheWriteTokens: 5, reasoningTokens: 1, serviceTier: "flex" }
  const address = memory.append(BlockDraft.output({ status: "completed", items: [{ kind: "text", text: "done" }], usage: measured }, root))
  const output = memory.get(address)
  assert.deepEqual(output?.body.kind === "output" ? output.body.usage : undefined, measured)
})

test("the chat wire reads the cache-write count under both spellings and the served tier off the chunk root", async () => {
  const chunks = async function* (): AsyncIterable<Json> {
    yield { service_tier: "priority", choices: [{ delta: { content: "hi" }, finish_reason: null }] }
    yield { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 1 } } }
  }
  const { response } = await foldStream(chunks())
  assert.deepEqual(response.usage, { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 4, cacheWriteTokens: 3, reasoningTokens: 1, serviceTier: "priority" })
  const vendor = async function* (): AsyncIterable<Json> {
    yield { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, cache_creation_input_tokens: 6 } }
  }
  assert.equal((await foldStream(vendor())).response.usage?.cacheWriteTokens, 6)
})

test("the catalog states a row's price facts and refuses a foreign price field; the cost prices each part of the input at its own rate", () => {
  const catalog = ModelCatalog.fromText(`
providers:
  p:
    protocol: openai
    auth_env: KEY
models:
  priced:
    provider: p
    wire: priced
    context_window: 1000
    max_output: 100
    price: { input: 2, cached_input: 0.2, cache_write: 2.5, output: 10 }
  bare:
    provider: p
    wire: bare
    context_window: 1000
    max_output: 100
`)
  const price = catalog.entry("priced").price
  assert.deepEqual(price, { input: 2, output: 10, cachedInput: 0.2, cacheWrite: 2.5 })
  assert.equal(catalog.entry("bare").price, undefined)
  assert.throws(() => ModelCatalog.fromText("providers:\n  p:\n    protocol: openai\n    auth_env: KEY\nmodels:\n  x:\n    provider: p\n    wire: x\n    context_window: 100\n    max_output: 10\n    price: { input: 1, output: 1, markup: 3 }\n"), /markup.*not a price field/)
  assert.throws(() => ModelCatalog.fromText("providers:\n  p:\n    protocol: openai\n    auth_env: KEY\nmodels:\n  x:\n    provider: p\n    wire: x\n    context_window: 100\n    max_output: 10\n    price: { input: -1, output: 1 }\n"), /price\.input.*non-negative/)
  // one million input tokens of which 400k cached and 100k written, one million output
  const usd = costOf({ input: 1_000_000, cachedInput: 400_000, cacheWrite: 100_000, output: 1_000_000, reasoning: 0, total: 2_000_000 }, price as NonNullable<typeof price>)
  assert.equal(usd, 500_000 * 2 / 1e6 + 400_000 * 0.2 / 1e6 + 100_000 * 2.5 / 1e6 + 10)
})

test("the accounting fold sums usage, cycles and outside acts along the line; a model change keeps the contract, a changed budget opens one", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const model = new ScriptedModel([
    withUsage(ScriptedModel.call("echo", { value: 1 }), 100),
    withUsage(ScriptedModel.call("echo", { value: 2 }), 200),
    withUsage(ScriptedModel.say("done"), 50),
    withUsage(ScriptedModel.say("again"), 30),
    withUsage(ScriptedModel.say("fresh"), 20),
  ])
  const resources = { steps: 16, tokens: 100_000 }
  const machine = new Machine({ machineId: "fold", limits: LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead(), resources, capabilities: { resources } })
  machine.start(fixture.export())
  const world = new World(machine, {})
  await world.run()
  let spent = world.spent()
  assert.equal(spent.steps, 3)
  assert.equal(spent.tokens.total, 350)
  assert.equal(spent.tokens.input, 347)
  assert.equal(spent.acts, 2)
  assert.equal(spent.contract.equals(machine.registers.tag), true)
  assert.ok(spent.bytes > 0)

  // the same table under another model: the contract stands, the count continues
  machine.select({ modelName: "other", model, limits: LIMITS, resources, capabilities: { resources } })
  await world.run()
  spent = world.spent()
  assert.equal(spent.steps, 4)
  assert.equal(spent.tokens.total, 380)

  // a changed table is a new contract: the count starts at the declaration that changed it
  const raised = { steps: 16, tokens: 200_000 }
  machine.select({ modelName: "other", model, limits: LIMITS, resources: raised, capabilities: { resources: raised } })
  await world.run()
  spent = world.spent()
  assert.equal(spent.steps, 1)
  assert.equal(spent.tokens.total, 20)
  assert.equal(spent.contract.equals(machine.registers.tag), true)
  machine.stop()
})

test("a returned child's spend folds into the caller at the return, and a live child's spend counts toward the contract", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let rootPasses = 0
  const model: Model = {
    respond: (context) => {
      if (context.argument?.text === "task") return Promise.resolve(withUsage(ScriptedModel.say("child done"), 70))
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(withUsage(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "task" }), 100))
      return Promise.resolve(withUsage(ScriptedModel.say("joined"), 10))
    },
  }
  const machine = new Machine({ machineId: "children", limits: LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead(), resources: { steps: 8 } })
  machine.start(fixture.export())
  const world = new World(machine, {})
  await world.run()
  const spent = world.spent()
  // the child answers at once, so its return may stand before the root's
  // second cycle: every root cycle after the call spends 10
  assert.equal(spent.tokens.total, 100 + 70 + 10 * (rootPasses - 1))
  assert.equal(spent.steps, rootPasses + 1)
  // the child's own line counts from its frame entry
  const returned = blocksAt(memory, [machine.registers.head]).find((block) => block.body.kind === "result" && block.body.call === undefined)
  const childHead = returned?.content[0]
  assert.ok(childHead?.kind === "block")
  const child = world.spentAt(childHead.block)
  assert.equal(child.tokens.total, 70)
  assert.equal(child.steps, 1)
  machine.stop()
})

test("the token wall refuses the next cycle before it runs and lands the watchdog with its numbers; the marks speak on the way", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const model = new ScriptedModel([
    withUsage(ScriptedModel.call("echo", { value: 1 }), 6_000),
    withUsage(ScriptedModel.call("echo", { value: 2 }), 6_000),
    withUsage(ScriptedModel.say("never"), 1),
  ])
  const machine = new Machine({ machineId: "wall", limits: LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead(), resources: { steps: 16, tokens: 10_000 } })
  machine.start(fixture.export())
  const world = new World(machine, {})
  const result = await world.run()
  assert.equal(result.halted, true)
  assert.equal(model.contexts.length, 2)
  assert.deepEqual(watchdogOf(memory, machine.registers.head), { error: "watchdog", exhausted: "tokens", spent: 12_000, budget: 10_000 })
  const monitors = blocksAt(memory, [machine.registers.head]).filter((block) => block.provenance === "monitor")
  const phases = monitors.map((block) => {
    const json = block.content.find((part) => part.kind === "json")
    return json?.kind === "json" && typeof json.value === "object" && json.value !== null && !Array.isArray(json.value) ? (json.value as { monitor?: string; phase?: string }) : undefined
  }).filter((held) => held?.monitor === "tokens").map((held) => held?.phase)
  // 6k crosses the half mark (5k); 12k crosses the convergence mark (10k - max(1.5k, 4k) = 6k)
  assert.deepEqual(phases, ["bearing", "convergence"])
  machine.stop()
})

test("the token monitor's margin holds one output window, and the progress monitor counts identical outputs from the first threshold to the wall", () => {
  assert.equal(TokenMonitor.margin(100_000, 4_000), 15_000)
  assert.equal(TokenMonitor.margin(10_000, 4_000), 4_000)
  assert.equal(TokenMonitor.margin(6_000, 4_000), 3_000)
  assert.deepEqual(TokenMonitor.schedule(100_000, 4_000).map((mark) => [mark.at, mark.call]), [[50_000, "bearing"], [66_667, "loop"], [85_000, "convergence"]])
  assert.equal(TokenMonitor.crossed(100_000, 4_000, 0, 49_999).length, 0)
  const two = TokenMonitor.crossed(100_000, 4_000, 49_999, 70_000)
  assert.deepEqual(two.map((word) => (word.find((part) => part.kind === "json") as unknown as { value: { phase: string } }).value.phase), ["bearing", "loop"])
  assert.throws(() => TokenMonitor.crossed(100_000, 4_000, 10, 5), /non-decreasing/)

  const same = { status: "completed" as const, items: [{ kind: "text" as const, text: "same" }] }
  const other = { status: "completed" as const, items: [{ kind: "text" as const, text: "other" }] }
  assert.equal(ProgressMonitor.repeats([]), 0)
  assert.equal(ProgressMonitor.repeats([same, same, other, same]), 2)
  // A-B-A-B is a loop of period two: four outputs inside it; A-B-A alone has not come round twice
  assert.equal(ProgressMonitor.repeats([same, other, same, other, same]), 5)
  assert.equal(ProgressMonitor.repeats([same, other, same]), 0)
  assert.equal(ProgressMonitor.repeats([same, other, other, same, other, other]), 6)
  assert.equal(ProgressMonitor.at(2), undefined)
  assert.ok(ProgressMonitor.at(3) !== undefined)
  assert.ok(ProgressMonitor.at(5) !== undefined)
  assert.equal(ProgressMonitor.at(6), undefined)
})

test("the progress guard speaks at three identical outputs and walls the pass at six", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const model = new ScriptedModel(Array.from({ length: 9 }, () => ScriptedModel.call("echo", { value: 7 })))
  const machine = new Machine({ machineId: "loop", limits: LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead(), resources: { steps: 32 } })
  machine.start(fixture.export())
  const world = new World(machine, {})
  const result = await world.run()
  assert.equal(result.halted, true)
  assert.equal(model.contexts.length, 6)
  assert.deepEqual(watchdogOf(memory, machine.registers.head), { error: "watchdog", exhausted: "progress", spent: 6, budget: 6 })
  const words = blocksAt(memory, [machine.registers.head]).filter((block) => block.provenance === "monitor")
  assert.equal(words.length, 3) // at three, four and five identical outputs
  machine.stop()
})

test("the frame ceiling refuses the fork past it with the capacity fault and serves the sibling; the depth ceiling refuses every fork below it", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let rootPasses = 0
  const model: Model = {
    respond: (context) => {
      if (context.argument?.text !== undefined && context.argument.text.startsWith("child")) return Promise.resolve(ScriptedModel.say("child done"))
      rootPasses += 1
      if (rootPasses === 1) {
        return Promise.resolve(ScriptedModel.bundle(
          { tool: "call", args: { system: "child.md", base: "head", argument: "child one" } },
          { tool: "call", args: { system: "child.md", base: "head", argument: "child two" } },
        ))
      }
      return Promise.resolve(ScriptedModel.say("joined"))
    },
  }
  const machine = new Machine({ machineId: "frames", limits: LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead(), resources: { steps: 8, frames: 1 } })
  machine.start(fixture.export())
  const world = new World(machine, {})
  await world.run()
  const results = blocksAt(memory, [machine.registers.head]).filter((block) => block.body.kind === "result" && block.body.call !== undefined)
  const codes = results.map((block) => {
    const json = block.content[0]
    return json?.kind === "json" && typeof json.value === "object" && json.value !== null && !Array.isArray(json.value) ? (json.value as { ok: boolean; error?: { code: string } }) : undefined
  })
  assert.equal(codes.filter((held) => held?.ok === true).length, 1)
  assert.deepEqual(codes.filter((held) => held?.ok === false).map((held) => held?.error?.code), ["capacity"])
  machine.stop()

  const shallowMemory = volatileMemory()
  let passes = 0
  const shallowModel: Model = {
    respond: () => {
      passes += 1
      return Promise.resolve(passes === 1 ? ScriptedModel.call("call", { system: "child.md", base: "head", argument: "child" }) : ScriptedModel.say("done"))
    },
  }
  const shallow = new Machine({ machineId: "depth", limits: LIMITS, memory: shallowMemory, model: shallowModel, tools: new Tools([]), head: new VolatileHead(), resources: { steps: 8, depth: 0 } })
  shallow.start(NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] }).export())
  await new World(shallow, {}).run()
  const refused = blocksAt(shallowMemory, [shallow.registers.head]).find((block) => block.body.kind === "result" && block.body.call !== undefined)
  const json = refused?.content[0]
  assert.match(JSON.stringify(json?.kind === "json" ? json.value : null), /capacity.*depth/)
  shallow.stop()
})

test("the slot ceiling refuses the outside act past it and lets the rest of the bundle land", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "echo", args: { value: 1 } }, { tool: "echo", args: { value: 2 } }, { tool: "echo", args: { value: 3 } }),
    ScriptedModel.say("done"),
  ])
  const machine = new Machine({ machineId: "slots", limits: LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead(), resources: { steps: 8, slots: 2 } })
  machine.start(fixture.export())
  await new World(machine, {}).run()
  const results = blocksAt(memory, [machine.registers.head]).filter((block) => block.body.kind === "result" && block.body.call !== undefined)
  const oks = results.map((block) => {
    const json = block.content[0]
    return json?.kind === "json" && typeof json.value === "object" && json.value !== null && !Array.isArray(json.value) ? (json.value as { ok: boolean }).ok : undefined
  })
  assert.deepEqual(oks.toSorted(), [false, true, true])
  machine.stop()
})

class FakeProcess implements ComputerProcess {
  #exit: (() => void) | undefined
  readonly #ended = new Promise<void>((resolve) => { this.#exit = resolve })
  write(bytes: Uint8Array): Promise<number> {
    return Promise.resolve(bytes.length)
  }
  close(): Promise<void> {
    return Promise.resolve()
  }
  async *events(): AsyncIterable<ComputerEvent> {
    await this.#ended
    yield { kind: "exit", code: 0, signal: null }
  }
  stop(): Promise<void> {
    this.#exit?.()
    return Promise.resolve()
  }
}

test("the session ceiling refuses the spawn past it with the capacity fault and never kills a live session", async () => {
  const computer: ComputerPort = { spawn: () => Promise.resolve(new FakeProcess()) }
  const sessions = new ComputerSessions({ computer, memory: volatileMemory(), launchWindowMs: 0, stopGraceMs: 5, capacity: () => 1 })
  sessions.connect(() => undefined)
  const origin = Address.parse(`sha256:${"b".repeat(64)}`)
  await sessions.open(sessions.name(origin, 0), { kind: "command", command: "one" })
  await assert.rejects(sessions.open(sessions.name(origin, 1), { kind: "command", command: "two" }), (error: unknown) => error instanceof CapacityFault && /1 live sessions of 1/.test(error.message))
  assert.equal(sessions.live().length + [...sessions.quiet() ? [] : [1]].length, 1)
  await sessions.shutdown()
})

const wireSystem = Address.parse(`sha256:${"c".repeat(64)}`)
const wireContext: ModelRequest = { system: { address: wireSystem, text: "system" }, messages: [], tools: [], addresses: new Map([["#cccccccccccc", wireSystem]]) }

test("the carrier tells a spend refusal from a rate limit: no wait mends money, so it traps at once, while a rate limit with its wait is retried", async () => {
  assert.equal(spendLimited(new OpenAI.APIError(402, { message: "payment required" }, "payment required", new Headers())), true)
  assert.equal(spendLimited(new OpenAI.APIError(429, { message: "You exceeded your current quota" }, "You exceeded your current quota", new Headers())), true)
  assert.equal(spendLimited(new OpenAI.APIError(429, { message: "You exceeded your current quota" }, "quota", new Headers({ "retry-after": "3" }))), false)
  assert.equal(spendLimited(new OpenAI.APIError(429, { message: "rate limit reached" }, "rate limit reached", new Headers())), false)
  let calls = 0
  const spend = new ChatModel({
    protocol: "openrouter",
    key: "test",
    wire: "test",
    fetch: (async () => {
      calls += 1
      return new Response('{"error":{"message":"Insufficient credits. Add more using https://openrouter.ai/settings/credits","code":402}}', { status: 402, headers: { "content-type": "application/json" } })
    }) as typeof globalThis.fetch,
    maxAttempts: 3,
    attemptTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
    retryDelayMs: 1,
  })
  await assert.rejects(spend.respond(wireContext), (error: unknown) => error instanceof ProcessorFault && error.code === "spend_limit")
  assert.equal(calls, 1)
})

test("the trace carries the resource page and the resource door redeclares the table", async (t) => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const model = new ScriptedModel([withUsage(ScriptedModel.say("done"), 500)])
  const resources = { steps: 9, tokens: 5_000 }
  const machine = new Machine({ machineId: "page", limits: LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead(), resources, price: { input: 1, output: 2 } })
  machine.start(fixture.export())
  const world = new World(machine, {})
  await world.run()
  let declared: Readonly<Record<string, unknown>> | undefined
  const server = new BerryServer({
    world,
    resources: {
      declare: (update) => {
        declared = update
        const next = { ...resources, ...(update as Record<string, number>) }
        world.select({ modelName: "model", model, limits: LIMITS, resources: next, capabilities: { resources: next } })
      },
    },
  })
  await server.listen(0)
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address !== undefined)
  const base = `http://127.0.0.1:${address.port}`
  const page = await (await fetch(`${base}/trace`)).json() as TracePage
  assert.deepEqual(page.resources?.declared, resources)
  assert.equal(page.resources?.spent.tokens.total, 500)
  assert.equal(page.resources?.spent.steps, 1)
  assert.equal(page.resources?.cost?.usd, (499 * 1 + 1 * 2) / 1e6)
  assert.equal(page.resources?.declare, true)

  const refused = await fetch(`${base}/resources`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: -1 }) })
  assert.equal(refused.status, 400)
  const raised = await fetch(`${base}/resources`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: 9_000 }) })
  assert.equal(raised.status, 200)
  assert.deepEqual(declared, { tokens: 9_000 })
  const after = await raised.json() as TracePage
  assert.equal(after.resources?.declared["tokens"], 9_000)
  // a new contract counts from the declaration that raised it
  assert.equal(after.resources?.spent.tokens.total, 0)

  const fixed = new BerryServer({ world })
  await fixed.listen(0)
  t.after(() => fixed.close())
  const fixedAddress = fixed.address()
  assert.ok(fixedAddress !== undefined)
  assert.equal((await fetch(`http://127.0.0.1:${fixedAddress.port}/resources`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 409)
  machine.stop()
})

test("the deadline monitor fires its wall at the budget, and the world lands the watchdog on the next boundary until a redeclaration lifts it", async () => {
  let walls = 0
  const monitor = new DeadlineMonitor({ budgetMs: 40, deliver: () => undefined, wall: () => { walls += 1 } })
  monitor.arm()
  await new Promise((resolve) => setTimeout(resolve, 120))
  monitor.disarm()
  assert.equal(walls, 1)

  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const model = new ScriptedModel([ScriptedModel.call("echo", { value: 1 }), ScriptedModel.say("after the wall")])
  const machine = new Machine({ machineId: "deadline", limits: LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead(), resources: { steps: 8, deadlineS: 1 } })
  machine.start(fixture.export())
  const world = new World(machine, {})
  await world.wall({ exhausted: "deadline", spent: 1, budget: 1 })
  for (let at = 0; at < 200 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(watchdogOf(memory, machine.registers.head), { error: "watchdog", exhausted: "deadline", spent: 1, budget: 1 })
  assert.equal(model.contexts.length, 0)
  // the operator's declaration lifts the wall: the next word runs
  world.select({ modelName: "model", model, limits: LIMITS, resources: { steps: 8, deadlineS: 2 }, capabilities: { resources: { steps: 8, deadlineS: 2 } } })
  world.send([{ kind: "text", text: "go" }])
  for (let at = 0; at < 400 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(model.contexts.length, 2)
  assert.equal(watchdogOf(memory, machine.registers.head), undefined)
  machine.stop()
})
