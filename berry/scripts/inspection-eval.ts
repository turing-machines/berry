import assert from "node:assert/strict"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { VolatileStorage, volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { Machine } from "../machine.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { Memory, type MemoryTrace } from "../memory/memory.ts"
import type { Model, Usage } from "../model.ts"
import { toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { contextBytes } from "../processor/context-size.ts"
import { Processor } from "../processor/processor.ts"
import { invocationAt, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { processorTools } from "../processor/tools.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, type Json } from "../utils/json.ts"
import { Logger, LogConfig, StderrSink, WireDirectory } from "../utils/log.ts"
import { evalValue } from "./eval-value.ts"
import {
  checkInspectionAnswer, checkInspectionGeneration, exhaustedInspectionScope, inspectionContext,
  inspectionModes, inspectionScenarios, prepareInspection, scriptedInspection,
  type InspectionMode, type InspectionScenario,
} from "./inspection-workload.ts"

export const inspectionEvalLimits = { resultBytes: 4096, contextBytes: 128_000, generations: 128, calls: 256, timeoutMs: 300_000 }
type Limits = typeof inspectionEvalLimits
const json = (value: unknown) => JSON.stringify(value, (_key, held: unknown) => held instanceof Uint8Array ? { bytes: held.length } : held)

export const runInspection = async (options: Readonly<{
  scenario: InspectionScenario; mode: InspectionMode; size: number; run: number
  model?: Model; limits?: Limits; record?: (entry: unknown) => void
}>) => {
  const limits = options.limits ?? inspectionEvalLimits
  let measuring = false, blockReads = 0, readBytes = 0, appendedBlocks = 0, appendedBytes = 0
  const observeMemory = (event: MemoryTrace) => {
    if (!measuring) return
    if (event.kind === "memory.get" && event.outcome === "standing") {
      blockReads++
      readBytes += event.dataBytes + 4 + event.edges * 32
    }
    if (event.kind === "memory.append" && event.outcome === "written") {
      appendedBlocks++
      appendedBytes += event.dataBytes + 4 + event.edges * 32
    }
  }
  const memory = new Memory(new VolatileStorage(), observeMemory)
  const workload = await prepareInspection(memory, options.scenario, options.size, options.run, limits.resultBytes)
  const initialBlocks = new Set(closure(memory, workload.head).map(block => String(block.address)))
  const fixtureRoot = memory.append(new Uint8Array(), [workload.head, ...(workload.outside === undefined ? [] : [workload.outside])])
  const fixture = exportBundle(memory, fixtureRoot)
  const names = new Map(processorTools(limits.resultBytes).map(tool => [String(toolDefinitionAddress(memory, tool.definition)), tool.definition.name]))
  const provider = options.model ?? scriptedInspection(memory, workload, options.mode)
  const heads = new VolatileHead()
  heads.compareExchange(undefined, workload.head)
  let generations = 0, calls = 0, projectionBytes = 0, peakProjectionBytes = 0, schemaBytes = 0
  const usage: Usage[] = []
  const errors: string[] = []
  const machine = new Machine({ memory, heads, resultBytes: limits.resultBytes,
    // Admission for this experiment is against the actually offered tool surface below.
    contextBytes: limits.contextBytes + 32_000,
    yield: createHostYield(),
    model: () => ({ generate: async (original, signal, generationOptions) => {
      const context = inspectionContext(original, options.mode)
      const bytes = contextBytes(context)
      projectionBytes += bytes
      peakProjectionBytes = Math.max(peakProjectionBytes, bytes)
      schemaBytes += Buffer.byteLength(JSON.stringify(context.tools))
      options.record?.({ kind: "context", projectionBytes: bytes, context })
      try {
        if (++generations > limits.generations) throw new Error("evaluation generation budget exhausted")
        if (bytes > limits.contextBytes) throw new Error("evaluation context byte budget exhausted")
        const generation = await provider.generate(context, signal, generationOptions)
        if (generation.usage !== undefined) usage.push(generation.usage)
        options.record?.({ kind: "generation", generation })
        calls += generation.items.filter(item => item.kind === "call").length
        if (calls > limits.calls) throw new Error("evaluation tool call budget exhausted")
        checkInspectionGeneration(generation, options.mode)
        return generation
      } catch (error) {
        errors.push(errorMessage(error))
        throw error
      }
    } }),
  })
  machine.start()
  const initialContext = inspectionContext(machine.compile(), options.mode)
  options.record?.({ kind: "initial", initialHead: String(workload.head), mode: options.mode, limits })
  const started = performance.now()
  measuring = true
  try { await machine.run(limits.generations + limits.calls + 8, AbortSignal.timeout(limits.timeoutMs)) }
  catch (error) { errors.push(errorMessage(error)) }
  measuring = false
  const elapsedMs = performance.now() - started
  const execution = machine.trace()
  const reads = new Set<string>()
  const pages: Json[] = []
  const callsByTool: Record<string, number> = {}
  let executedCalls = 0
  for (const { address, event } of execution.events) {
    if (initialBlocks.has(String(address)) || event.kind !== "result") continue
    executedCalls++
    const invocation = invocationAt(memory, event.request, event.slot)
    const name = names.get(String(invocation.tool))
    const label = name ?? String(invocation.tool)
    callsByTool[label] = (callsByTool[label] ?? 0) + 1
    if (name === "load") reads.add(reference(event.value))
    if (name === "referrers") {
      try { pages.push(decodeJson(memory.get(event.value)!.data())) } catch { /* A failed query is not a page. */ }
    }
  }
  const final = readEvent(memory, machine.head)
  let answer: Json = null
  try { if (final.kind === "return") answer = evalValue(memory, final.value) }
  catch (error) { errors.push(errorMessage(error)) }
  const correctness = checkInspectionAnswer(answer, workload)
  const originalsRead = options.scenario !== "history" && options.scenario !== "annotations"
    || workload.sources.every(source => reads.has(reference(source)))
  const scopeExhausted = options.scenario !== "annotations-absent" || exhaustedInspectionScope(memory, workload, reads, pages)
  const bundle = machine.export()
  let replay = true
  try {
    const restored = volatileMemory()
    const head = importBundle(restored, bundle)
    assert.deepEqual(new Processor(restored, { resultBytes: limits.resultBytes }).compile(head), machine.compile())
  } catch (error) { replay = false; errors.push(errorMessage(error)) }
  const tokens = (field: keyof Usage): number | null => usage.length === 0 || usage.some(item => item[field] === undefined)
    ? null : usage.reduce((total, item) => total + item[field]!, 0)
  const summary = {
    scenario: options.scenario, mode: options.mode, size: options.size, run: options.run,
    kind: options.model === undefined ? "scripted-harness-only" : "live-model",
    initialHead: String(workload.head), limits,
    success: errors.length === 0 && machine.status === "terminal" && correctness.answer && correctness.sources && originalsRead && scopeExhausted && replay,
    correctness: { ...correctness, originalsRead, scopeExhausted, terminal: machine.status === "terminal", replay },
    answer, expected: { answer: workload.expected, sources: workload.sources.map(reference) },
    metrics: { generations, attemptedCalls: calls, executedCalls, callsByTool, elapsedMs, projectionBytes, peakProjectionBytes, schemaBytes,
      inputTokens: tokens("input"), outputTokens: tokens("output"), cachedInputTokens: tokens("cached"), reasoningTokens: tokens("reasoning"),
      generationsWithUsage: usage.length, usageComplete: usage.length === generations,
      blockReads, readBytes, appendedBlocks, appendedBytes, fixtureBlocks: initialBlocks.size, fixtureBytes: fixture.length,
      annotationSetup: workload.annotationSetup ?? null },
    errors: [...new Set(errors)],
  }
  return { summary, bundle, fixture, initialContext, trace: execution }
}

if (import.meta.main) {
  const environment = new URL("../../.env", import.meta.url)
  if (existsSync(environment)) loadEnvFile(environment)
  const argv = process.argv.slice(2)
  const option = (name: string, fallback: string): string => {
    const at = argv.indexOf(name)
    if (at < 0) return fallback
    const value = argv[at + 1]
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} requires a value`)
    argv.splice(at, 2)
    return value
  }
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const value = Number(option(name, String(fallback)))
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be ${min} through ${max}`)
    return value
  }
  const runs = integer("--runs", 1, 1, 20)
  const sizeOption = option("--sizes", "8")
  const sizes = sizeOption.split(",").map(Number)
  if (new Set(sizes).size !== sizes.length || sizes.some(n => !Number.isSafeInteger(n) || n < 4 || n > 2048)) throw new Error("sizes must be distinct integers from 4 through 2048")
  const modeOption = option("--modes", "baseline,history,diff,referrers,all")
  const modes = modeOption.split(",") as InspectionMode[]
  if (new Set(modes).size !== modes.length || modes.some(mode => !inspectionModes.includes(mode))) throw new Error("unknown or duplicate modes")
  const selected = option("--scenario", "all")
  const scenarios = inspectionScenarios.filter(scenario => selected === "all" || scenario === selected)
  if (scenarios.length === 0) throw new Error(`unknown scenario ${selected}`)
  const limits = { ...inspectionEvalLimits,
    contextBytes: integer("--context-bytes", inspectionEvalLimits.contextBytes, 16_000, 1_000_000),
    generations: integer("--generations", inspectionEvalLimits.generations, 1, 1024),
    calls: integer("--calls", inspectionEvalLimits.calls, 1, 2048),
    timeoutMs: integer("--timeout-ms", inspectionEvalLimits.timeoutMs, 1000, 1_800_000),
  }
  if (argv.some(name => name.startsWith("--"))) throw new Error(`unknown argument ${argv.find(name => name.startsWith("--"))}`)
  const models = argv.length === 0 ? ["scripted"] : argv
  const directory = process.env.EVAL_DIR === undefined ? mkdtempSync(join(tmpdir(), "berry-inspection-eval-")) : resolve(process.env.EVAL_DIR)
  mkdirSync(directory, { recursive: true })
  const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
  const summaries: (Awaited<ReturnType<typeof runInspection>>["summary"] & { model: string })[] = []
  const fingerprint = new Map<string, string>()
  console.log(json({ directory, models, scenarios, modes, sizes, runs, limits }))
  for (const name of models) {
    const logger = new Logger("eval", new LogConfig("debug"), new StderrSink(join(directory, `${encodeURIComponent(name)}.jsonl`)))
    const model = name === "scripted" ? undefined : new ModelFactory({ catalog, authority: () => ({ environment: process.env }), maxConcurrency: 1, maxAttempts: 2,
      timeoutMs: Math.min(limits.timeoutMs, 90_000), maxRequestBytes: 8 * 1024 * 1024, fetch: globalThis.fetch,
      log: logger.channel("model"), wire: WireDirectory.fromEnvironment(process.env),
    }).create(name, { maxOutput: 4096 })
    for (let run = 1; run <= runs; run++) for (const size of sizes) for (const scenario of scenarios) {
      // Rotate order deterministically so the full arm is not always the last provider request.
      const rotation = (run - 1 + scenarios.indexOf(scenario)) % modes.length
      const order = [...modes.slice(rotation), ...modes.slice(0, rotation)]
      for (const mode of order) {
        const prefix = join(directory, `${encodeURIComponent(name)}-${scenario}-${size}-${run}-${mode}`)
        writeFileSync(`${prefix}.contexts.jsonl`, "", { flag: "wx" })
        const result = await runInspection({ scenario, mode, size, run, limits, ...(model === undefined ? {} : { model }),
          record: entry => appendFileSync(`${prefix}.contexts.jsonl`, json(entry) + "\n"),
        })
        const key = `${scenario}/${size}/${run}`
        if (fingerprint.has(key)) assert.equal(result.summary.initialHead, fingerprint.get(key), "A/B initial graph changed")
        fingerprint.set(key, result.summary.initialHead)
        const summary = { model: name, ...result.summary }
        summaries.push(summary)
        writeFileSync(`${prefix}.bundle`, result.bundle)
        writeFileSync(`${prefix}.fixture.bundle`, result.fixture)
        writeFileSync(`${prefix}.trace.json`, json(result.trace))
        writeFileSync(`${prefix}.summary.json`, JSON.stringify(summary, null, 2))
        console.log(json(summary))
        writeFileSync(join(directory, "summary.json"), JSON.stringify(summaries, null, 2))
      }
    }
  }
  const pairs = summaries.filter(row => row.mode !== "baseline").flatMap(row => {
    const baseline = summaries.find(base => base.mode === "baseline" && base.model === row.model && base.scenario === row.scenario && base.size === row.size && base.run === row.run)
    if (baseline === undefined) return []
    const delta = (key: "inputTokens" | "outputTokens" | "executedCalls" | "projectionBytes" | "elapsedMs" | "appendedBytes") => {
      const left = baseline.metrics[key], right = row.metrics[key]
      return left === null || right === null ? null : right - left
    }
    return [{ model: row.model, scenario: row.scenario, size: row.size, run: row.run, mode: row.mode, kind: row.kind,
      baselineSuccess: baseline.success, treatmentSuccess: row.success,
      comparableCost: row.kind === "live-model" && baseline.success && row.success,
      treatmentMinusBaseline: { inputTokens: delta("inputTokens"), outputTokens: delta("outputTokens"), calls: delta("executedCalls"), projectionBytes: delta("projectionBytes"), elapsedMs: delta("elapsedMs"), appendedBytes: delta("appendedBytes") },
    }]
  })
  writeFileSync(join(directory, "pairs.json"), JSON.stringify(pairs, null, 2))
  const report = ["# Memory inspection A/B evaluation", "",
    "Scripted rows use oracle-fed final speech after controlled tool calls. They validate the harness, not model quality or savings.", "",
    "All arms share the same initial graph, task, visible root capabilities and limits. Only offered/allowed tools differ. History uses a controlled base move, not model-authored compaction.", "",
    "Success requires the answer, exact sources, required original reads, complete absence evidence, terminal state and Bundle replay. Failures remain in the denominator.", "",
    "| Model | Scenario | Size | Mode | Successes / runs | Tool receipts |", "|---|---|---:|---|---:|---|",
  ]
  const groups = new Map<string, typeof summaries>()
  for (const row of summaries) {
    const key = `${row.model}|${row.scenario}|${row.size}|${row.mode}`
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  for (const [key, rows] of groups) {
    const calls: Record<string, number> = {}
    for (const row of rows) for (const [tool, count] of Object.entries(row.metrics.callsByTool)) calls[tool] = (calls[tool] ?? 0) + count
    report.push(`| ${key.split("|").join(" | ")} | ${rows.filter(row => row.success).length} / ${rows.length} | ${Object.entries(calls).map(([tool, count]) => `${tool}: ${count}`).join(", ")} |`)
  }
  report.push("", "## Paired costs", "",
    "Treatment minus baseline; negative means lower cost. Only live pairs with both arms successful appear here. A quality win with a failed baseline remains in the table above, not a cost saving. Repetitions are descriptive, not a significance test.", "",
    "| Model | Scenario | Size | Run | Mode | Input tokens Δ | Output tokens Δ | Calls Δ | Elapsed ms Δ | Appended bytes Δ |",
    "|---|---|---:|---:|---|---:|---:|---:|---:|---:|")
  for (const row of pairs.filter(row => row.comparableCost)) {
    const delta = row.treatmentMinusBaseline
    report.push(`| ${row.model} | ${row.scenario} | ${row.size} | ${row.run} | ${row.mode} | ${delta.inputTokens ?? "unreported"} | ${delta.outputTokens ?? "unreported"} | ${delta.calls} | ${delta.elapsedMs?.toFixed(0)} | ${delta.appendedBytes} |`)
  }
  report.push("", "Full usage (including cache/reasoning where reported), projection/schema bytes, Memory reads, write overhead, errors and oracle outcomes are in summary.json. Missing token counts are null; bytes are never relabeled as tokens. Cached tokens are a subset of input tokens and reasoning tokens a subset of output tokens.", "",
    "Annotation setup reports the canonical bytes of scoped notes and verification Blocks separately; fixtureBytes includes the complete fixture envelope, including the inaccessible outside note. Runtime appendedBytes includes tool reports and execution records, not just annotation content.", "")
  writeFileSync(join(directory, "report.md"), report.join("\n"))
  console.log(json({ directory, passed: summaries.filter(row => row.success).length, total: summaries.length, pairs: pairs.length,
    interpretation: "Scripted rows validate plumbing only. Compare live correctness on all pairs; cost deltas establish savings only for pairs where both arms succeed. Negative deltas favor the treatment." }))
  if (summaries.some(row => !row.success)) process.exitCode = 1
}
