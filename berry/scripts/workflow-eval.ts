import { argumentOf } from "./eval-value.ts"
import { errorMessage } from "../utils/errors.cjs"
import { parseJson } from "../utils/parse-json.cjs"
import { LogConfig, Logger, StderrSink, WireDirectory } from "../utils/log.ts"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { loadEnvFile } from "node:process"
import { createInterface } from "node:readline"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { VolatileStorage } from "../adapters/storage/volatile-storage.ts"
import { Diagnostics } from "../composition/diagnostics.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { Memory } from "../memory/memory.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import type { Model } from "../model.ts"
import { isObservation } from "../processor/compile.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { checkRecursion } from "./recursion-check.ts"
import { checkFanout, checkStress, fanoutJobs } from "./fanout-check.ts"
import { checkWorkflow } from "./workflow-check.ts"
import { stressJobs } from "./stress-workload.ts"

const environment = new URL("../../.env", import.meta.url)
if (existsSync(environment)) loadEnvFile(environment)

const root = join(import.meta.dirname, "..")
const catalog = ModelCatalog.fromText(readFileSync(join(root, "catalog", "models.yaml"), "utf8"))
const recursion = process.argv[2] === "--recursion"
const fanout = process.argv[2] === "--fanout"
const stress = process.argv[2] === "--stress"
const injectAddressTypo = process.env["EVAL_INJECT_ADDRESS_TYPO"] === "1"
if (injectAddressTypo && !stress) throw new Error("EVAL_INJECT_ADDRESS_TYPO requires --stress")
const scenario = recursion ? "recursion" : fanout ? "fanout" : stress ? "stress" : "workflow"
const suppliedModels = process.argv.slice(recursion || fanout || stress ? 3 : 2)
const models = suppliedModels.length > 0 ? suppliedModels : ["minimax-m3", "gpt-5-mini", "glm-5.3"]
const workers = stress ? Number(process.env["EVAL_WORKERS"] ?? 100) : 10
if (!Number.isSafeInteger(workers) || workers < 1 || workers > 1_000) throw new Error("EVAL_WORKERS must be an integer from 1 through 1000")
const limits = { frameSteps: Number(process.env["EVAL_FRAME_STEPS"] ?? 64), maxConcurrency: Number(process.env["EVAL_MODEL_CONCURRENCY"] ?? 64), requestTimeoutMs: Number(process.env["EVAL_REQUEST_TIMEOUT_MS"] ?? 180_000), maxSteps: stress ? workers * 4 + 64 : 64, timeoutMs: Number(process.env["EVAL_TIMEOUT_MS"] ?? 900_000), mainMaxOutput: stress ? Math.min(128_000, Math.max(32_768, workers * 128)) : 4_096, workerMaxOutput: 4_096 }
for (const name of ["frameSteps", "maxConcurrency", "requestTimeoutMs", "timeoutMs"] as const) if (!Number.isSafeInteger(limits[name]) || limits[name] < 1) throw new Error(`${name} must be a positive integer`)
const bundle = compileSeed(readSource(join(root, "tests", "fixtures", scenario)), scenario === "workflow" ? "workflow" : "main")
const bundleHash = createHash("sha256").update(bundle).digest("hex")
const directory = process.env["EVAL_DIR"] === undefined ? mkdtempSync(join(tmpdir(), `berry-${scenario}-`)) : resolve(process.env["EVAL_DIR"])
mkdirSync(directory, { recursive: true })

let failed = false
for (const [index, name] of models.entries()) {
  const started = performance.now()
  const cpuStarted = process.cpuUsage()
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  const prefix = join(directory, `${index + 1}-${encodeURIComponent(name)}`)
  const artifacts = { log: `${prefix}.jsonl`, bundle: `${prefix}.bundle`, summary: `${prefix}.summary.json` }
  const log = new Logger("eval", new LogConfig(process.env["LOG"]), new StderrSink(artifacts.log)).with({ model: name, evaluation: prefix })
  const diagnostics = new Diagnostics(log, () => performance.now())
  const trace: (MachineTrace | ProcessorTrace)[] = []
  const memory = new Memory(new VolatileStorage(), diagnostics.observe)
  let machine: Machine | undefined
  let execution: ReturnType<Diagnostics["summary"]> | undefined
  let outcome: Readonly<{ ok: boolean }> & Readonly<Record<string, unknown>>
  log.info("eval.begin", { scenario, workers: stress || fanout ? workers : undefined, bundleHash, ...limits, log: process.env["LOG"] ?? "warn" })
  try {
    const graphRoot = importBundle(memory, bundle)
    const graph = closure(memory, graphRoot)
    assert.equal(graph.length, recursion ? 2 : fanout || stress ? 4 : 16)
    const incoming = new Map<string, number>()
    for (const block of graph) for (const edge of block.edges) incoming.set(edge.toString(), (incoming.get(edge.toString()) ?? 0) + 1)
    assert.equal([...incoming.values()].filter((count) => count > 1).length, 0)
    const factory = new ModelFactory({ wire: WireDirectory.fromEnvironment(process.env), maxRequestBytes: 8 * 1024 * 1024, catalog, authority: () => ({ environment: process.env }), maxConcurrency: limits.maxConcurrency, maxAttempts: 2, timeoutMs: limits.requestTimeoutMs, fetch: globalThis.fetch, log: log.channel("model") })
    const model = factory.create(name, { maxOutput: limits.mainMaxOutput })
    const providerWorker = stress ? factory.create(name, { maxOutput: limits.workerMaxOutput }) : model
    const workerModel: Model = injectAddressTypo ? { generate: async (context, signal) => {
      if (context.messages.filter(message => !isObservation(message)).length !== 1) return providerWorker.generate(context, signal)
      const first = context.messages.find(message => message.role === "user")?.content[0]
      assert.ok(first?.kind === "text")
      const argument = argumentOf(context) as { task: string }
      const address = argument.task.slice(7)
      const wrong = `${address.slice(0, 48)}${address.slice(49)}${address.endsWith("0") ? "1" : "0"}`
      return ScriptedModel.call("load", { from: `sha256:${wrong}` })
    } } : providerWorker
    machine = new Machine({
      memory, heads: new VolatileHead(), resultBytes: 1_000_000, model: (target) => target.equals(graphRoot) ? model : workerModel,
      yield: createHostYield(),
      frameSteps: limits.frameSteps,
      clock: () => performance.now(),
      observe: (event) => { trace.push(event); diagnostics.observe(event) },
    })
    const jobs = stress ? stressJobs(memory, workers) : fanoutJobs
    const argument = appendValue(memory, recursion ? { self: reference(graphRoot), n: 4 } : fanout || stress ? { jobs } : {}, "origin argument")
    const initial = (await machine.start(bundle, argument))
    let runError: string | undefined
    try { await machine.run(limits.maxSteps, AbortSignal.timeout(limits.timeoutMs)) } catch (error) {
      runError = errorMessage(error)
    }
    execution = diagnostics.summary()
    const generations = trace.filter((event) => event.kind === "machine.model").length
    log.info("eval.verify", { head: machine.head.toString(), steps: generations })
    const checked = recursion ? checkRecursion(memory, machine, initial.sessid, trace, 4) : stress ? checkStress(memory, machine, initial.sessid, trace) : fanout ? checkFanout(memory, machine, initial.sessid, trace) : checkWorkflow(memory, machine, initial.sessid, trace)
    if (injectAddressTypo) {
      assert.ok(trace.some((event) => event.kind === "processor.rejection" && event.reason.includes("nearby visible reference")), "injected typo must produce a visible-address hint")
      assert.ok(trace.some((event) => event.kind === "machine.tool.begin"), "the Model must recover to a valid tool invocation")
      assert.ok("artifactOk" in checked && checked.artifactOk, "address repair must produce the correct final artifact")
    }
    outcome = { ...checked, ok: checked.ok && runError === undefined, ...(runError === undefined ? {} : { phase: "execution", error: runError }), root: graphRoot.toString(), bundleBytes: bundle.length, bundleBlocks: graph.length, sharedBlocks: 0, processorSteps: generations, generations }
  } catch (error) {
    execution ??= diagnostics.summary()
    outcome = { ok: false, phase: "execution", error: errorMessage(error), trace: trace.slice(-80) }
  }
  // Preserve the selected graph even after a provider error or step-limit failure.
  try {
    if (machine !== undefined) writeFileSync(artifacts.bundle, machine.export())
  } catch (error) {
    outcome = { ...outcome, ok: false, exportError: errorMessage(error) }
  }
  const milliseconds = performance.now() - started
  const cpu = process.cpuUsage(cpuStarted)
  delay.disable()
  const resource = { peakRssKiB: process.resourceUsage().maxRSS, cpuUserMs: cpu.user / 1_000, cpuSystemMs: cpu.system / 1_000, eventLoop: { p99Ms: delay.percentile(99) / 1e6, maxMs: delay.max / 1e6 } }
  const provider = { peakGenerations: 0, peakWaiting: 0, maxQueueWaitMs: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, completedGenerations: 0, failedGenerations: 0, retries: 0, httpErrors: {} as Record<string, number>, transportErrors: {} as Record<string, number> }
  const activeGenerations = new Set<string>()
  if (existsSync(artifacts.log)) for await (const line of createInterface({ input: createReadStream(artifacts.log), crlfDelay: Infinity })) {
    if (!line.includes('"channel":"model"')) continue
    const record = parseJson(line) as { event: string; request: string; turn: number; data: { status?: number; waiting?: number; waitMs?: number; causeCode?: string; usage?: Record<string, number> } }
    const generation = `${record.request}:${record.turn}`
    if (record.event === "model.generate.begin") activeGenerations.add(generation)
    if (["model.generate.end", "model.generate.failed", "model.generate.cancelled"].includes(record.event)) activeGenerations.delete(generation)
    provider.peakGenerations = Math.max(provider.peakGenerations, activeGenerations.size)
    if (record.event.startsWith("model.queue.")) {
      provider.peakWaiting = Math.max(provider.peakWaiting, record.data.waiting ?? 0)
      provider.maxQueueWaitMs = Math.max(provider.maxQueueWaitMs, record.data.waitMs ?? 0)
    }
    if (record.event === "model.http.failed") {
      const code = record.data.causeCode ?? "unknown"
      provider.transportErrors[code] = (provider.transportErrors[code] ?? 0) + 1
    }
    if (record.event === "model.generate.end") {
      provider.completedGenerations += 1
      for (const key of ["inputTokens", "outputTokens", "cachedTokens", "reasoningTokens"] as const) provider[key] += record.data.usage?.[key] ?? 0
    }
    if (record.event === "model.generate.failed") provider.failedGenerations += 1
    if (record.event === "model.http.retry") provider.retries += 1
    if (record.event === "model.http.end" && record.data.status !== undefined && record.data.status >= 400) {
      const status = String(record.data.status)
      provider.httpErrors[status] = (provider.httpErrors[status] ?? 0) + 1
    }
  }
  const summary = { scenario, model: name, injectAddressTypo, ...outcome, milliseconds, limits, resource, provider, bundleHash, diagnostics: execution, artifacts }
  writeFileSync(artifacts.summary, `${JSON.stringify(summary, null, 2)}\n`)
  log[summary.ok ? "info" : "warn"]("eval.end", { ok: summary.ok, milliseconds: summary.milliseconds, artifacts })
  console.log(JSON.stringify(summary))
  if (!summary.ok) failed = true
}
if (failed) process.exitCode = 1
