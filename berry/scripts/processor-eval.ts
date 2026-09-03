import { existsSync, readFileSync } from "node:fs"
import { loadEnvFile } from "node:process"
import { parse } from "yaml"
import { link, type Source } from "../link.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import type { Address } from "../memory/address.ts"
import { Memory, type ByteStorage, type MemoryTrace } from "../memory/memory.ts"
import { encodeHex } from "../processor/hex.ts"
import type { Context, FinishReason, Generation, GenerationItem, Model } from "../processor/model.ts"
import { Processor, type ProcessorTrace } from "../processor/processor.ts"
import { instructionAt, isInstruction, readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { isJsonObject, type Json } from "../processor/json.ts"

const environment = new URL("../../.env", import.meta.url)
if (existsSync(environment)) loadEnvFile(environment)

type Provider = Readonly<{ protocol: string; auth_env: string; base_url?: string }>
type ModelRow = Readonly<{
  provider: string
  wire: string
  max_output: number
  upstream?: readonly string[]
  temperature?: number
}>
type Catalog = Readonly<{
  providers: Readonly<Record<string, Provider>>
  models: Readonly<Record<string, ModelRow>>
}>

const catalog = parse(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8")) as Catalog
const argv = process.argv.slice(2)
const scenarioOption = argv.indexOf("--scenario")
if (scenarioOption >= 0 && argv[scenarioOption + 1] === undefined) throw new Error("--scenario requires a name")
const scenarioName = scenarioOption < 0 ? undefined : argv[scenarioOption + 1]
const selected = scenarioOption < 0 ? argv : argv.filter((_, at) => at !== scenarioOption && at !== scenarioOption + 1)
const models = selected.length === 0 ? [process.env["BERRY_MODEL"] ?? "minimax-m3"] : selected
const traceEnabled = process.env["BERRY_EVAL_TRACE"] === "1"

type EvalTrace = Readonly<{ space: "source" | "runtime"; event: MemoryTrace | ProcessorTrace }>

class VolatileStorage implements ByteStorage {
  readonly #bytes = new Map<string, Uint8Array>()

  read(address: Address): Uint8Array | undefined {
    return this.#bytes.get(address.toString())?.slice()
  }

  write(address: Address, bytes: Uint8Array): void {
    this.#bytes.set(address.toString(), bytes.slice())
  }
}

const flavor = (schema: Json): Json => {
  if (Array.isArray(schema)) return schema.map(flavor)
  if (!isJsonObject(schema)) return schema
  const out: { [key: string]: Json } = Object.fromEntries(Object.entries(schema).map(([name, value]) => [name, flavor(value)]))
  if (out["type"] === undefined && Array.isArray(out["enum"]) && out["enum"].every((value) => typeof value === "string")) out["type"] = "string"
  if (out["type"] === undefined && Array.isArray(out["anyOf"])) {
    out["type"] = [...new Set(out["anyOf"].flatMap((branch) => isJsonObject(branch) && typeof branch["type"] === "string" ? [branch["type"]] : []))]
  }
  return out
}

const callId = (id: string | undefined): string => {
  if (id === undefined) throw new Error("tool message has no call id")
  return `call_${id.slice(0, 12)}_${id.split(":").at(-1)}`
}

const messages = (context: Context): readonly object[] => {
  const system = context.argument === undefined ? context.system : `${context.system}\n\n---\nargument ${JSON.stringify(context.argument)}`
  const out: object[] = [{ role: "system", content: system }]
  for (const message of context.messages) {
    if (message.role === "assistant") {
      out.push({
        role: "assistant",
        content: message.content,
        ...(message.calls === undefined ? {} : {
          tool_calls: message.calls.map((call) => ({
            id: callId(call.id),
            type: "function",
            function: { name: call.tool, arguments: JSON.stringify(call.arguments) },
          })),
        }),
      })
    } else if (message.role === "tool") out.push({ role: "tool", tool_call_id: callId(message.call), content: message.content })
    else out.push({ role: "user", content: message.content })
  }
  if (out.length === 1) out.push({ role: "user", content: "Begin." })
  return out
}

type WireResponse = Readonly<{
  choices?: readonly Readonly<{
    message?: Readonly<{
      content?: string | null
      tool_calls?: readonly Readonly<{ function?: Readonly<{ name?: string; arguments?: string }> }>[]
    }>
    finish_reason?: string | null
  }>[]
}>

class WireModel implements Model {
  generations = 0
  readonly trace: object[] = []
  readonly #name: string
  readonly #row: ModelRow
  readonly #provider: Provider
  readonly #key: string

  constructor(name: string) {
    const row = catalog.models[name]
    if (row === undefined) throw new Error(`model is absent from catalog: ${name}`)
    const provider = catalog.providers[row.provider]
    if (provider === undefined) throw new Error(`provider is absent from catalog: ${row.provider}`)
    const key = process.env[provider.auth_env]
    if (key === undefined || key === "") throw new Error(`environment is missing ${provider.auth_env}`)
    this.#name = name
    this.#row = row
    this.#provider = provider
    this.#key = key
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    this.generations += 1
    const endpoint = this.#provider.base_url ?? (this.#provider.protocol === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1")
    const response = await fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      ...(signal === undefined ? {} : { signal }),
      headers: { authorization: `Bearer ${this.#key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: this.#row.wire,
        messages: messages(context),
        tools: context.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: flavor(tool.parameters) } })),
        max_tokens: Math.min(this.#row.max_output, 4096),
        temperature: this.#row.temperature ?? 0,
        ...(this.#provider.protocol !== "openrouter" || this.#row.upstream === undefined ? {} : { provider: { order: this.#row.upstream, allow_fallbacks: false } }),
      }),
    })
    const body = await response.json() as WireResponse
    if (!response.ok) throw new Error(`${this.#name} wire ${response.status}: ${JSON.stringify(body)}`)
    const choice = body.choices?.[0]
    const message = choice?.message
    if (message === undefined) throw new Error(`${this.#name} returned no message`)
    const items: GenerationItem[] = []
    if (typeof message.content === "string" && message.content.trim() !== "") items.push({ kind: "text", text: message.content.trim() })
    for (const call of message.tool_calls ?? []) {
      if (call.function?.name === undefined) throw new Error(`${this.#name} returned an unnamed tool call`)
      items.push({ kind: "call", tool: call.function.name, arguments: JSON.parse(call.function.arguments ?? "{}") as Json })
    }
    if (items.length === 0) throw new Error(`${this.#name} returned neither text nor a tool call`)
    const wireReason = choice?.finish_reason
    const reasons: Readonly<Record<string, FinishReason>> = { stop: "stop", tool_calls: "tool", function_call: "tool", length: "limit" }
    const finishReason = wireReason === null || wireReason === undefined ? undefined : reasons[wireReason]
    if (finishReason === undefined) throw new Error(`${this.#name} returned unsupported finish reason: ${JSON.stringify(wireReason)}`)
    this.trace.push({ argument: context.argument, output: items, finishReason })
    return { items, finishReason }
  }
}

type Metrics = {
  steps: number
  maxDepth: number
  instructions: string[]
  callSystems: string[]
  fanouts: number[]
}

const terminal = (head: Address, memory: Memory): boolean => {
  const event = readEvent(memory, head)
  return event.kind === "output" && event.finishReason === "stop"
}

const execute = async (processor: Processor, model: Model, memory: Memory, initial: Address, metrics: Metrics, depth = 0): Promise<Address> => {
  if (depth > 8) throw new Error("frame depth exceeds 8")
  metrics.maxDepth = Math.max(metrics.maxDepth, depth)
  let head = initial
  for (let count = 0; count < 12; count += 1) {
    if (terminal(head, memory)) return head
    const before = new Set(line(memory, head).map(({ address }) => address.toString()))
    const context = processor.compile(head)
    const generation = await model.generate(context, AbortSignal.timeout(120_000))
    const advanced = processor.step(head, generation)
    metrics.steps += 1
    const added = line(memory, advanced).filter(({ address }) => !before.has(address.toString()))
    for (const { event } of added) {
      if (event.kind !== "output") continue
      const instructions = event.items.filter(isInstruction)
      metrics.instructions.push(...instructions.map((instruction) => instruction.kind))
      metrics.callSystems.push(...instructions.flatMap((instruction) => instruction.kind === "call" ? [instruction.system.toString()] : []))
      const calls = instructions.filter((instruction) => instruction.kind === "call").length
      if (calls > 1) metrics.fanouts.push(calls)
    }
    const receipts = added.flatMap(({ event }) => event.kind === "receipt" ? [event] : [])
    const children = await Promise.all(receipts.map((receipt) => execute(processor, model, memory, receipt.frame, metrics, depth + 1)))
    head = children.reduce((caller, child) => processor.join(caller, child), advanced)
  }
  throw new Error("frame exceeds 12 processor steps")
}

type Scenario = Readonly<{
  name: string
  source: Source
  final: string
  instructions: Readonly<Record<string, number>>
  maxDepth: number
  fanouts: readonly number[]
  bundleBlocks: number
  sharedBlocks: number
  externalCalls: number
  input?: string
  artifact?: string
}>

const dynamicChild = "If argument.token is delta answer exactly DYNAMIC_CHILD_OK without tools."
const dynamicChildBytes = encodeHex(new TextEncoder().encode(dynamicChild))

const allScenarios: readonly Scenario[] = [
  {
    name: "isa",
    source: {
      root: "root",
      units: new Map([
        ["root", ["One action per turn. First call store with data=68656c6c6f and edges=[]. After its result call load from the returned address. After load call system=", { symbol: "child" }, " with base=head and argument={\"token\":\"alpha\"}. After the child result answer exactly ISA_OK without tools."]],
        ["child", ["If argument token is alpha answer exactly CHILD_OK without tools."]],
      ]),
    },
    final: "ISA_OK",
    instructions: { store: 1, load: 1, call: 1 },
    maxDepth: 1,
    fanouts: [],
    bundleBlocks: 2,
    sharedBlocks: 0,
    externalCalls: 0,
  },
  {
    name: "nested",
    source: {
      root: "root",
      units: new Map([
        ["root", ["On your first turn you have no result yet: you MUST call system=", { symbol: "middle" }, " with base equal to the literal string \"head\" and argument={\"level\":1}. Do not answer NESTED_OK until that tool result arrives. After it arrives answer exactly NESTED_OK without tools."]],
        ["middle", ["On your first turn, if argument level is 1, you have no result yet: you MUST call system=", { symbol: "leaf" }, " with base equal to the literal string \"head\" and argument={\"level\":2}. Do not answer MIDDLE_OK until that tool result arrives. After it arrives answer exactly MIDDLE_OK without tools."]],
        ["leaf", ["If argument level is 2 answer exactly LEAF_OK without tools."]],
      ]),
    },
    final: "NESTED_OK",
    instructions: { call: 2 },
    maxDepth: 2,
    fanouts: [],
    bundleBlocks: 3,
    sharedBlocks: 0,
    externalCalls: 0,
  },
  {
    name: "nested-fanout",
    source: {
      root: "root",
      units: new Map([
        ["root", ["On the first turn issue exactly TWO call tool calls in the SAME response: system=", { symbol: "left" }, " base=head argument={\"branch\":\"left\"}, and system=", { symbol: "right" }, " base=head argument={\"branch\":\"right\"}. After BOTH results answer exactly FANOUT_OK without tools."]],
        ["left", ["On the first turn issue exactly TWO call tool calls in the SAME response: system=", { symbol: "left-a" }, " base=head argument={\"leaf\":\"left-a\"}, and system=", { symbol: "left-b" }, " base=head argument={\"leaf\":\"left-b\"}. After BOTH results answer exactly LEFT_OK without tools."]],
        ["right", ["On the first turn issue exactly TWO call tool calls in the SAME response: system=", { symbol: "right-a" }, " base=head argument={\"leaf\":\"right-a\"}, and system=", { symbol: "right-b" }, " base=head argument={\"leaf\":\"right-b\"}. After BOTH results answer exactly RIGHT_OK without tools."]],
        ["left-a", ["If argument leaf is left-a answer exactly LEFT_A_OK without tools."]],
        ["left-b", ["If argument leaf is left-b answer exactly LEFT_B_OK without tools."]],
        ["right-a", ["If argument leaf is right-a answer exactly RIGHT_A_OK without tools."]],
        ["right-b", ["If argument leaf is right-b answer exactly RIGHT_B_OK without tools."]],
      ]),
    },
    final: "FANOUT_OK",
    instructions: { call: 6 },
    maxDepth: 2,
    fanouts: [2, 2, 2],
    bundleBlocks: 7,
    sharedBlocks: 0,
    externalCalls: 0,
  },
  {
    name: "graph-workflow",
    source: {
      root: "root",
      units: new Map([
        ["root", ["Run the graph workflow without inventing addresses. First load manifest=", { symbol: "manifest" }, ". From that load tool result, copy the two distinct addresses printed inside `edges {A, B}`; never call the manifest address itself and never repeat an address. Issue exactly TWO call tool calls in the SAME response, one with system=A and one with system=B, each with base=head and argument={\"job\":\"audit\"}. After BOTH branch results arrive, call reducer=", { symbol: "reducer" }, " with base=head and argument={\"results\":[\"ALPHA_OK\",\"BETA_OK\"]}. After REDUCE_OK arrives, call store with data=434f4d504c45585f4f4b and edges containing exactly the three terminal addresses printed at the ends of the two branch call results and the reducer call result. After the store result arrives answer exactly COMPLEX_OK without tools."]],
        ["manifest", ["The two edges are the complete branch set. Call both concurrently.", { symbol: "alpha-worker" }, { symbol: "beta-worker" }]],
        ["alpha-worker", ["First load registry=", { symbol: "alpha-registry" }, ". From that load tool result, copy the two distinct addresses printed inside `edges {A, B}`; never call the registry address itself and never repeat an address. Issue exactly TWO call tool calls in the SAME response, one with system=A and one with system=B, each with base=head and argument={\"branch\":\"alpha\"}. After BOTH results answer exactly ALPHA_OK without tools."]],
        ["beta-worker", ["First load registry=", { symbol: "beta-registry" }, ". From that load tool result, copy the two distinct addresses printed inside `edges {A, B}`; never call the registry address itself and never repeat an address. Issue exactly TWO call tool calls in the SAME response, one with system=A and one with system=B, each with base=head and argument={\"branch\":\"beta\"}. After BOTH results answer exactly BETA_OK without tools."]],
        ["reducer", ["If argument.results contains both ALPHA_OK and BETA_OK, answer exactly REDUCE_OK without tools."]],
        ["alpha-registry", ["alpha reviewers", { symbol: "alpha-reviewer-1" }, { symbol: "alpha-reviewer-2" }]],
        ["beta-registry", ["beta reviewers", { symbol: "beta-reviewer-1" }, { symbol: "beta-reviewer-2" }]],
        ["alpha-reviewer-1", ["First load evidence=", { symbol: "shared-evidence" }, ". After its result call store with data=414c5048415f534841524544 and edges=[evidence]. After the store result answer exactly ALPHA_SHARED_OK without tools."]],
        ["alpha-reviewer-2", ["First load evidence=", { symbol: "alpha-evidence" }, ". After its result call store with data=414c5048415f50524956415445 and edges=[evidence]. After the store result answer exactly ALPHA_PRIVATE_OK without tools."]],
        ["beta-reviewer-1", ["First load evidence=", { symbol: "shared-evidence" }, ". After its result call store with data=424554415f534841524544 and edges=[evidence]. After the store result answer exactly BETA_SHARED_OK without tools."]],
        ["beta-reviewer-2", ["First load evidence=", { symbol: "beta-evidence" }, ". After its result call store with data=424554415f50524956415445 and edges=[evidence]. After the store result answer exactly BETA_PRIVATE_OK without tools."]],
        ["shared-evidence", ["shared evidence: policy revision 7"]],
        ["alpha-evidence", ["alpha evidence: sample 41"]],
        ["beta-evidence", ["beta evidence: sample 73"]],
      ]),
    },
    final: "COMPLEX_OK",
    instructions: { call: 7, load: 7, store: 5 },
    maxDepth: 2,
    fanouts: [2, 2, 2],
    bundleBlocks: 14,
    sharedBlocks: 1,
    externalCalls: 0,
    artifact: "434f4d504c45585f4f4b",
  },
  {
    name: "base-windows",
    source: {
      root: "root",
      units: new Map([
        ["root", ["Execute this frame-window conformance fixture. The operator's message states an inherited color. On the first turn issue exactly TWO calls to the same system=", { symbol: "child" }, " in the SAME response. The first call must use base=base and argument={\"mode\":\"inherit\"}. The second must use base=head and argument={\"mode\":\"isolated\"}. After both results, answer exactly BASE_WINDOWS_OK without tools."]],
        ["child", ["Inspect argument.mode and the visible user messages. For mode=inherit, answer exactly INHERITED_OK only when the sentence `The inherited color is cobalt.` is visible. For mode=isolated, answer exactly ISOLATED_OK only when that sentence is absent. Otherwise answer exactly WINDOW_FAIL. Never use tools."]],
      ]),
    },
    final: "BASE_WINDOWS_OK",
    instructions: { call: 2 },
    maxDepth: 1,
    fanouts: [2],
    bundleBlocks: 2,
    sharedBlocks: 0,
    externalCalls: 0,
    input: "The inherited color is cobalt.",
  },
  {
    name: "dynamic-system",
    source: {
      root: "root",
      units: new Map([
        ["root", [`First call store with data=${dynamicChildBytes} and edges equal to the JSON empty array []. There are zero edge addresses: do not put "head", "base", or any other value in edges. This creates a system that is absent from the starting Bundle. After the store result, call system equal to the returned address with base=head and argument={"token":"delta"}. After DYNAMIC_CHILD_OK returns, answer exactly DYNAMIC_OK without tools.`]],
      ]),
    },
    final: "DYNAMIC_OK",
    instructions: { call: 1, store: 1 },
    maxDepth: 1,
    fanouts: [],
    bundleBlocks: 1,
    sharedBlocks: 0,
    externalCalls: 1,
  },
  {
    name: "deep-chain",
    source: {
      root: "root",
      units: new Map([
        ["root", ["There are exactly two states. If no call result is visible, call system=", { symbol: "depth-1" }, " exactly once with base=head and argument equal to the literal string depth-1. If a call result is visible, never use another tool and answer exactly DEEP_OK."]],
        ["depth-1", ["There are exactly two states. If no call result is visible, call system=", { symbol: "depth-2" }, " exactly once with base=head and argument equal to the literal string depth-2. If a call result is visible, never use another tool and answer exactly DEPTH_1_OK."]],
        ["depth-2", ["There are exactly two states. If no call result is visible, call system=", { symbol: "depth-3" }, " exactly once with base=head and argument equal to the literal string depth-3. If a call result is visible, never use another tool and answer exactly DEPTH_2_OK."]],
        ["depth-3", ["There are exactly two states. If no call result is visible, call system=", { symbol: "depth-4" }, " exactly once with base=head and argument equal to the literal string depth-4. If a call result is visible, never use another tool and answer exactly DEPTH_3_OK."]],
        ["depth-4", ["There are exactly two states. If no call result is visible, call system=", { symbol: "depth-5" }, " exactly once with base=head and argument equal to the literal string depth-5. If a call result is visible, never use another tool and answer exactly DEPTH_4_OK."]],
        ["depth-5", ["If argument is the string depth-5, answer exactly DEPTH_5_OK without tools."]],
      ]),
    },
    final: "DEEP_OK",
    instructions: { call: 5 },
    maxDepth: 5,
    fanouts: [],
    bundleBlocks: 6,
    sharedBlocks: 0,
    externalCalls: 0,
  },
]

const scenarios = scenarioName === undefined ? allScenarios : allScenarios.filter((scenario) => scenario.name === scenarioName)
if (scenarios.length === 0) throw new Error(`unknown scenario: ${scenarioName}`)

const counts = (instructions: readonly string[]): Readonly<Record<string, number>> => Object.fromEntries([...new Set(instructions)].sort().map((kind) => [kind, instructions.filter((held) => held === kind).length]))
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)
const sameCounts = (left: Readonly<Record<string, number>>, right: Readonly<Record<string, number>>): boolean => {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  return [...keys].every((key) => left[key] === right[key])
}

const sharedBlocks = (blocks: ReturnType<typeof closure>): number => {
  const incoming = new Map<string, number>()
  for (const block of blocks) for (const edge of block.edges) incoming.set(edge.toString(), (incoming.get(edge.toString()) ?? 0) + 1)
  return [...incoming.values()].filter((count) => count > 1).length
}

const verifyArtifact = (memory: Memory, head: Address, data: string): void => {
  const history = line(memory, head)
  const calls: Address[] = []
  const stores: Address[] = []
  for (const { event } of history) {
    if (event.kind !== "result") continue
    const instruction = instructionAt(memory, event.request, event.slot)
    if (instruction.kind === "call") calls.push(event.value)
    if (instruction.kind === "store") stores.push(event.value)
  }
  const artifact = stores.at(-1)
  if (artifact === undefined) throw new Error("root produced no artifact")
  const block = memory.get(artifact)
  if (block === undefined) throw new Error("root artifact does not stand")
  if (encodeHex(block.data()) !== data) throw new Error(`artifact data is ${encodeHex(block.data())}, expected ${data}`)
  const actual = block.edges.map(String).sort()
  const expected = calls.map(String).sort()
  if (!same(actual, expected)) throw new Error(`artifact edges are ${JSON.stringify(actual)}, expected call results ${JSON.stringify(expected)}`)
}

const results: object[] = []
let failed = false
for (const name of models) {
  for (const scenario of scenarios) {
    const started = Date.now()
    let model: WireModel | undefined
    const trace: EvalTrace[] = []
    const observe = (space: EvalTrace["space"]) => (event: MemoryTrace | ProcessorTrace): void => {
      const entry = { space, event } as const
      trace.push(entry)
      if (traceEnabled) console.log(JSON.stringify({ trace: entry }))
    }
    try {
      const sourceMemory = new Memory(new VolatileStorage(), observe("source"))
      const root = link(sourceMemory, scenario.source)
      const linked = closure(sourceMemory, root)
      if (linked.length !== scenario.bundleBlocks) throw new Error(`Bundle has ${linked.length} blocks, expected ${scenario.bundleBlocks}`)
      const shared = sharedBlocks(linked)
      if (shared !== scenario.sharedBlocks) throw new Error(`Bundle has ${shared} shared blocks, expected ${scenario.sharedBlocks}`)
      const bundle = exportBundle(sourceMemory, root)
      const memory = new Memory(new VolatileStorage(), observe("runtime"))
      const imported = importBundle(memory, bundle)
      if (!imported.equals(root)) throw new Error("Bundle import changed the root")
      model = new WireModel(name)
      const processor = new Processor(memory, observe("runtime"))
      const metrics: Metrics = { steps: 0, maxDepth: 0, instructions: [], callSystems: [], fanouts: [] }
      const boot = processor.boot(root, { scenario: scenario.name })
      const initial = scenario.input === undefined ? boot : processor.input(boot, [{ kind: "text", text: scenario.input }])
      const head = await execute(processor, model, memory, initial, metrics)
      const output = readEvent(memory, head)
      const final = output.kind === "output" ? output.items.filter((item) => !isInstruction(item)).map((item) => item.text).join("\n") : ""
      const actualCounts = counts(metrics.instructions)
      const actualFanouts = [...metrics.fanouts].sort((left, right) => left - right)
      if (final !== scenario.final) throw new Error(`final is ${JSON.stringify(final)}, expected ${JSON.stringify(scenario.final)}`)
      if (!sameCounts(actualCounts, scenario.instructions)) throw new Error(`instructions are ${JSON.stringify(actualCounts)}, expected ${JSON.stringify(scenario.instructions)}`)
      if (metrics.maxDepth !== scenario.maxDepth) throw new Error(`depth is ${metrics.maxDepth}, expected ${scenario.maxDepth}`)
      if (!same(actualFanouts, scenario.fanouts)) throw new Error(`fanouts are ${JSON.stringify(actualFanouts)}, expected ${JSON.stringify(scenario.fanouts)}`)
      const standing = new Set(linked.map((block) => block.address.toString()))
      const externalCalls = metrics.callSystems.filter((system) => !standing.has(system)).length
      if (externalCalls !== scenario.externalCalls) throw new Error(`calls outside the starting Bundle are ${externalCalls}, expected ${scenario.externalCalls}`)
      if (scenario.artifact !== undefined) verifyArtifact(memory, head, scenario.artifact)
      const result = { model: name, scenario: scenario.name, ok: true, milliseconds: Date.now() - started, generations: model.generations, processorSteps: metrics.steps, bundleBytes: bundle.length, bundleBlocks: linked.length, sharedBlocks: shared, externalCalls, instructions: actualCounts, maxDepth: metrics.maxDepth, fanouts: actualFanouts, traceEvents: trace.length }
      results.push(result)
      console.log(JSON.stringify(result))
    } catch (error) {
      failed = true
      const result = { model: name, scenario: scenario.name, ok: false, milliseconds: Date.now() - started, error: error instanceof Error ? error.message : String(error), modelTrace: model?.trace, coreTrace: trace.slice(-80) }
      results.push(result)
      console.log(JSON.stringify(result))
    }
  }
}

console.log(JSON.stringify({ ok: !failed, scenarios: results.length, passed: results.filter((result) => (result as { ok?: boolean }).ok === true).length }))
if (failed) process.exitCode = 1
