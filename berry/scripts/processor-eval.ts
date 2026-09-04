import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadEnvFile } from "node:process"
import { isDeepStrictEqual } from "node:util"
import { HostComputer } from "../adapters/host-computer.ts"
import { ModelFactory } from "../adapters/model-factory.ts"
import { ModelExecutor } from "../adapters/model-executor.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import type { ContextDescriptorSource, OperatingSource } from "../composition/source.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { ModelCatalog } from "../model/catalog.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import { encodeJson } from "../processor/json.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { BashExecutor } from "../world/bash-executor.ts"

const environment = new URL("../../.env", import.meta.url)
if (existsSync(environment)) loadEnvFile(environment)
const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
const factory = new ModelFactory({ catalog, environment: process.env, maxAttempts: 2, timeoutMs: 120_000, fetch: globalThis.fetch })

const argv = process.argv.slice(2)
const scenarioAt = argv.indexOf("--scenario")
if (scenarioAt >= 0 && argv[scenarioAt + 1] === undefined) throw new Error("--scenario requires a name")
const selectedScenario = scenarioAt < 0 ? undefined : argv[scenarioAt + 1]
const selectedModels = scenarioAt < 0 ? argv : argv.filter((_, at) => at !== scenarioAt && at !== scenarioAt + 1)
const models = selectedModels.length === 0 ? [process.env["BERRY_MODEL"] ?? "minimax-m3"] : selectedModels

const parameters = Object.freeze({ type: "object" as const, additionalProperties: true })
const descriptor = (name: string, body: string, tools: readonly string[] = [], executor?: string): ContextDescriptorSource => Object.freeze({
  name,
  description: `${name} evaluation context descriptor`,
  parameters,
  ...(executor === undefined ? {} : { executor }),
  tools: Object.freeze([...tools]),
  body,
})
const source = (...descriptors: readonly ContextDescriptorSource[]): OperatingSource => new Map(descriptors.map((held) => [held.name, held]))

type Scenario = Readonly<{
  name: string
  source: OperatingSource
  final: string
  invocations: Readonly<Record<string, number>>
  maxDepth: number
  fanouts: readonly number[]
  bundleBlocks: number
  sharedBlocks: number
}>

const scenarios: readonly Scenario[] = [
  {
    name: "tools-and-context-descriptor",
    source: source(
      descriptor("root", "Use one action per turn. First store data=68656c6c6f and edges=[]. After its result load the returned Address. After the load result call `child` with {\"token\":\"alpha\"}. After CHILD_OK returns answer exactly PROCESSOR_OK.", ["child"]),
      descriptor("child", "If argument.token is alpha answer exactly CHILD_OK without tools."),
    ),
    final: "PROCESSOR_OK",
    invocations: { store: 1, load: 1, child: 1 },
    maxDepth: 1,
    fanouts: [],
    bundleBlocks: 5,
    sharedBlocks: 1,
  },
  {
    name: "nested",
    source: source(
      descriptor("root", "If no result is visible call `middle` once with {\"level\":1}. After MIDDLE_OK returns answer exactly NESTED_OK.", ["middle"]),
      descriptor("middle", "If no result is visible call `leaf` once with {\"level\":2}. After LEAF_OK returns answer exactly MIDDLE_OK.", ["leaf"]),
      descriptor("leaf", "If argument.level is 2 answer exactly LEAF_OK without tools."),
    ),
    final: "NESTED_OK",
    invocations: { leaf: 1, middle: 1 },
    maxDepth: 2,
    fanouts: [],
    bundleBlocks: 7,
    sharedBlocks: 1,
  },
  {
    name: "nested-fanout",
    source: source(
      descriptor("root", "Call `left` and `right` in the SAME response with {}. After both results answer exactly FANOUT_OK.", ["left", "right"]),
      descriptor("left", "Call `left_a` and `left_b` in the SAME response with {}. After both results answer exactly LEFT_OK.", ["left_a", "left_b"]),
      descriptor("right", "Call `right_a` and `right_b` in the SAME response with {}. After both results answer exactly RIGHT_OK.", ["right_a", "right_b"]),
      descriptor("left_a", "Answer exactly LEFT_A_OK without tools."),
      descriptor("left_b", "Answer exactly LEFT_B_OK without tools."),
      descriptor("right_a", "Answer exactly RIGHT_A_OK without tools."),
      descriptor("right_b", "Answer exactly RIGHT_B_OK without tools."),
    ),
    final: "FANOUT_OK",
    invocations: { left: 1, left_a: 1, left_b: 1, right: 1, right_a: 1, right_b: 1 },
    maxDepth: 2,
    fanouts: [2, 2, 2],
    bundleBlocks: 15,
    sharedBlocks: 1,
  },
  {
    name: "shared-tool",
    source: source(
      descriptor("root", "Call `left` and `right` in the SAME response with {}. After both results answer exactly SHARED_OK.", ["left", "right"]),
      descriptor("left", "Call `shared` once with {\"branch\":\"left\"}. After its result answer exactly LEFT_OK.", ["shared"]),
      descriptor("right", "Call `shared` once with {\"branch\":\"right\"}. After its result answer exactly RIGHT_OK.", ["shared"]),
      descriptor("shared", "Answer exactly LEAF_OK without tools."),
    ),
    final: "SHARED_OK",
    invocations: { left: 1, right: 1, shared: 2 },
    maxDepth: 2,
    fanouts: [2],
    bundleBlocks: 9,
    sharedBlocks: 2,
  },
  {
    name: "model-to-bash-fanout",
    source: source(
      descriptor("root", "Call `left` with {\"branch\":\"left\"} and `right` with {\"branch\":\"right\"} in the SAME response. After their terminal texts are LEFT_CODE_OK and RIGHT_CODE_OK, answer exactly CODE_FANOUT_OK.", ["left", "right"]),
      descriptor("left", "input=$(cat)\n[ \"$input\" = '{\"branch\":\"left\"}' ] || exit 7\nprintf LEFT_CODE_OK", [], "bash"),
      descriptor("right", "input=$(cat)\n[ \"$input\" = '{\"branch\":\"right\"}' ] || exit 7\nprintf RIGHT_CODE_OK", [], "bash"),
    ),
    final: "CODE_FANOUT_OK",
    invocations: { left: 1, right: 1 },
    maxDepth: 1,
    fanouts: [2],
    bundleBlocks: 8,
    sharedBlocks: 1,
  },
]

const chosen = selectedScenario === undefined ? scenarios : scenarios.filter((scenario) => scenario.name === selectedScenario)
if (chosen.length === 0) throw new Error(`unknown scenario: ${selectedScenario}`)

class CountedModel implements Model {
  generations = 0
  readonly #model: Model

  constructor(model: Model) { this.#model = model }

  generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    this.generations += 1
    return this.#model.generate(context, signal)
  }
}

const count = (values: readonly string[]): Readonly<Record<string, number>> => Object.fromEntries([...new Set(values)].sort().map((value) => [value, values.filter((held) => held === value).length]))
const equal = (left: unknown, right: unknown): boolean => isDeepStrictEqual(left, right)
const incomingShared = (blocks: ReturnType<typeof closure>): number => {
  const incoming = new Map<string, number>()
  for (const block of blocks) for (const edge of block.edges) incoming.set(edge.toString(), (incoming.get(edge.toString()) ?? 0) + 1)
  return [...incoming.values()].filter((value) => value > 1).length
}

let failed = false
for (const modelName of models) {
  for (const scenario of chosen) {
    const started = Date.now()
    const workspace = mkdtempSync(join(tmpdir(), "berry-processor-eval-"))
    const trace: (MachineTrace | ProcessorTrace)[] = []
    let model: CountedModel | undefined
    try {
      const bundle = compileSeed(scenario.source, "root")
      const memory = volatileMemory()
      const root = importBundle(memory, bundle)
      const graph = closure(memory, root)
      if (graph.length !== scenario.bundleBlocks) throw new Error(`Bundle has ${graph.length} blocks, expected ${scenario.bundleBlocks}`)
      const shared = incomingShared(graph)
      if (shared !== scenario.sharedBlocks) throw new Error(`graph has ${shared} shared blocks, expected ${scenario.sharedBlocks}`)
      model = new CountedModel(factory.create(modelName, { maxOutput: 4_096 }))
      const computer = new HostComputer({ root: workspace, environment: {}, isolated: false })
      const machine = new Machine({
        memory,
        heads: new VolatileHead(),
        executors: [new ModelExecutor(() => model as CountedModel), new BashExecutor(memory, computer, 30_000, 65_536)],
        observe: (event) => trace.push(event),
      })
      machine.start(bundle, memory.append(encodeJson({ scenario: scenario.name }), []))
      const execution = await machine.run(128, AbortSignal.timeout(900_000))
      const terminal = readEvent(memory, execution.head)
      const final = terminal.kind === "output" ? terminal.items.flatMap((item) => item.kind === "text" ? [item.text] : []).join("\n") : ""
      const outputs = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.output" }> => event.kind === "processor.output")
      const actualInvocations = count(outputs.flatMap((event) => event.invocations.map((invocation) => invocation.name)))
      const forks = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.fork" }> => event.kind === "processor.fork")
      const perRequest = count(forks.map((event) => event.request))
      const fanouts = Object.values(perRequest).filter((calls) => calls > 1).sort((left, right) => left - right)
      const depth = Math.max(0, ...forks.map((event) => line(memory, Address.parse(event.frame)).filter(({ event }) => event.kind === "frame").length))
      if (final !== scenario.final) throw new Error(`final is ${JSON.stringify(final)}, expected ${JSON.stringify(scenario.final)}`)
      if (!equal(actualInvocations, scenario.invocations)) throw new Error(`invocations are ${JSON.stringify(actualInvocations)}, expected ${JSON.stringify(scenario.invocations)}`)
      if (!equal(fanouts, scenario.fanouts)) throw new Error(`fanouts are ${JSON.stringify(fanouts)}, expected ${JSON.stringify(scenario.fanouts)}`)
      if (depth !== scenario.maxDepth) throw new Error(`depth is ${depth}, expected ${scenario.maxDepth}`)
      console.log(JSON.stringify({ model: modelName, scenario: scenario.name, ok: true, milliseconds: Date.now() - started, generations: model.generations, processorSteps: execution.steps, bundleBlocks: graph.length, sharedBlocks: shared, invocations: actualInvocations, maxDepth: depth, fanouts }))
    } catch (error) {
      failed = true
      console.log(JSON.stringify({ model: modelName, scenario: scenario.name, ok: false, milliseconds: Date.now() - started, generations: model?.generations, error: error instanceof Error ? error.message : String(error), trace: trace.slice(-60) }))
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  }
}
if (failed) process.exitCode = 1
