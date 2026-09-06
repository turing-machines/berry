import { countValues } from "../utils/collections.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, encodeJson } from "../utils/json.ts"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { LogConfig, Logger, StderrSink } from "../utils/log.ts"
import { Diagnostics } from "../composition/diagnostics.ts"
import { ModelFactory } from "../adapters/model-factory.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import type { ContextDescriptorSource, SourceSet } from "../compiler/source-format.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { ModelCatalog } from "../model/catalog.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { checkProcessor, type ProcessorRequirements } from "./processor-check.ts"

const environment = new URL("../../.env", import.meta.url)
if (existsSync(environment)) loadEnvFile(environment)
const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
const directory = process.env["EVAL_DIR"] === undefined ? mkdtempSync(join(tmpdir(), "berry-processor-")) : resolve(process.env["EVAL_DIR"])
mkdirSync(directory, { recursive: true })

const argv = process.argv.slice(2)
const scenarioAt = argv.indexOf("--scenario")
if (scenarioAt >= 0 && argv[scenarioAt + 1] === undefined) throw new Error("--scenario requires a name")
const selectedScenario = scenarioAt < 0 ? undefined : argv[scenarioAt + 1]
const selectedModels = scenarioAt < 0 ? argv : argv.filter((_, at) => at !== scenarioAt && at !== scenarioAt + 1)
const models = selectedModels.length === 0 ? [process.env["BERRY_MODEL"] ?? "minimax-m3"] : selectedModels
const resultBytes = 1_000_000

const parameters = Object.freeze({ type: "object" as const, additionalProperties: true })
const descriptor = (name: string, body: string, tools: readonly string[] = []): ContextDescriptorSource => Object.freeze({
  name,
  description: `${name} evaluation context descriptor`,
  parameters,
  tools: Object.freeze([...tools]),
  body,
})
const source = (...descriptors: readonly ContextDescriptorSource[]): SourceSet => new Map(descriptors.map((held) => [held.name, held]))

type Scenario = Readonly<{
  name: string
  source: SourceSet
  final: string
  requirements: ProcessorRequirements
  bundleBlocks: number
  sharedBlocks: number
}>

const scenarios: readonly Scenario[] = [
  {
    name: "tools-and-context-descriptor",
    source: source(
      descriptor("root", "Use at most one tool invocation per response. First invoke store with value equal to the string hello. After its result load with from equal to the returned Address. After the load result call `child` with {\"token\":\"alpha\"}. After CHILD_OK returns answer exactly PROCESSOR_OK.", ["child"]),
      descriptor("child", "If argument.token is alpha answer exactly CHILD_OK without tools."),
    ),
    final: "PROCESSOR_OK",
    requirements: { batches: [{ parent: ["root"], children: ["child"] }], roundTrip: "hello" },
    bundleBlocks: 4,
    sharedBlocks: 0,
  },
  {
    name: "nested",
    source: source(
      descriptor("root", "If no result is visible call `middle` once with {\"level\":1}. After MIDDLE_OK returns answer exactly NESTED_OK.", ["middle"]),
      descriptor("middle", "If no result is visible call `leaf` once with {\"level\":2}. After LEAF_OK returns answer exactly MIDDLE_OK.", ["leaf"]),
      descriptor("leaf", "If argument.level is 2 answer exactly LEAF_OK without tools."),
    ),
    final: "NESTED_OK",
    requirements: { batches: [{ parent: ["root"], children: ["middle"] }, { parent: ["root", "middle"], children: ["leaf"] }] },
    bundleBlocks: 6,
    sharedBlocks: 0,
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
    requirements: { batches: [
      { parent: ["root"], children: ["left", "right"] },
      { parent: ["root", "left"], children: ["left_a", "left_b"] },
      { parent: ["root", "right"], children: ["right_a", "right_b"] },
    ] },
    bundleBlocks: 14,
    sharedBlocks: 0,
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
    requirements: { batches: [
      { parent: ["root"], children: ["left", "right"] },
      { parent: ["root", "left"], children: ["shared"] },
      { parent: ["root", "right"], children: ["shared"] },
    ] },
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

const incomingShared = (blocks: ReturnType<typeof closure>): number => {
  const incoming = new Map<string, number>()
  for (const block of blocks) for (const edge of block.edges) incoming.set(edge.toString(), (incoming.get(edge.toString()) ?? 0) + 1)
  return [...incoming.values()].filter((value) => value > 1).length
}

let failed = false
for (const modelName of models) {
  for (const scenario of chosen) {
    const started = Date.now()
    const trace: (MachineTrace | ProcessorTrace)[] = []
    let model: CountedModel | undefined
    let machine: Machine | undefined
    const prefix = join(directory, `${encodeURIComponent(modelName)}-${scenario.name}`)
    const artifacts = { bundle: `${prefix}.bundle`, log: `${prefix}.jsonl`, summary: `${prefix}.summary.json` }
    const log = new Logger("eval", new LogConfig(process.env["LOG"] ?? "debug"), new StderrSink(artifacts.log))
    const diagnostics = new Diagnostics(log, () => performance.now())
    const factory = new ModelFactory({ maxRequestBytes: 8 * 1024 * 1024, catalog, environment: process.env, maxAttempts: 2, timeoutMs: 120_000, fetch: globalThis.fetch, log: log.channel("model") })
    const report = (data: Readonly<Record<string, unknown>>): void => {
      const result = { ...data, artifacts }
      writeFileSync(artifacts.summary, `${JSON.stringify(result, null, 2)}\n`)
      console.log(JSON.stringify(result))
    }
    try {
      const bundle = compileSeed(scenario.source, "root")
      const memory = volatileMemory()
      const root = importBundle(memory, bundle)
      const graph = closure(memory, root)
      if (graph.length !== scenario.bundleBlocks) throw new Error(`Bundle has ${graph.length} blocks, expected ${scenario.bundleBlocks}`)
      const shared = incomingShared(graph)
      if (shared !== scenario.sharedBlocks) throw new Error(`graph has ${shared} shared blocks, expected ${scenario.sharedBlocks}`)
      model = new CountedModel(factory.create(modelName, { maxOutput: 4_096 }))
      machine = new Machine({
        memory,
        heads: new VolatileHead(),
        resultBytes,
        model: () => model as CountedModel,
        observe: (event) => { trace.push(event); diagnostics.observe(event) },
      })
      machine.start(bundle, memory.append(encodeJson({ scenario: scenario.name }), []))
      const execution = await machine.run(128, AbortSignal.timeout(900_000))
      const terminal = readEvent(memory, execution.head)
      const content = terminal.kind === "return" ? terminal.content.flatMap((item) => item.kind === "text" ? [item.text] : []).join("\n") : ""
      // An explicit return may carry its answer entirely in the addressed value.
      const value = terminal.kind === "return" && content === "" ? decodeJson(memory.get(terminal.value)!.data()) : undefined
      const final = content || (typeof value === "string" ? value : "")
      const outputs = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.output" }> => event.kind === "processor.output")
      const actualInvocations = countValues(outputs.flatMap((event) => event.invocations.map((invocation) => invocation.name)))
      const forks = trace.filter((event): event is Extract<ProcessorTrace, { kind: "processor.fork" }> => event.kind === "processor.fork")
      const perRequest = countValues(forks.map((event) => event.request))
      const fanouts = Object.values(perRequest).filter((calls) => calls > 1).sort((left, right) => left - right)
      const depth = Math.max(0, ...forks.map((event) => line(memory, Address.parse(event.frame)).filter(({ event }) => event.kind === "frame").length))
      checkProcessor(memory, machine, trace, scenario.requirements)
      report({ model: modelName, scenario: scenario.name, ok: true, milliseconds: Date.now() - started, generations: model.generations, processorSteps: execution.steps, bundleBlocks: graph.length, sharedBlocks: shared, invocations: actualInvocations, maxDepth: depth, fanouts, final, exactResponse: final === scenario.final })
    } catch (error) {
      failed = true
      report({ model: modelName, scenario: scenario.name, ok: false, milliseconds: Date.now() - started, generations: model?.generations, error: errorMessage(error), trace: trace.slice(-60) })
    } finally {
      if (machine !== undefined) writeFileSync(artifacts.bundle, machine.export())
    }
  }
}
if (failed) process.exitCode = 1
