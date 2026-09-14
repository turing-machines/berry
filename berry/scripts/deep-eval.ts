import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Diagnostics } from "../composition/diagnostics.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { errorMessage } from "../utils/errors.cjs"
import { Logger, LogConfig, StderrSink, WireDirectory } from "../utils/log.ts"
import { checkDeep } from "./deep-check.ts"
import { deepScenarios, prepareDeep } from "./deep-workload.ts"
import { scriptedDeep } from "./deep-scripted.ts"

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
const runs = Number(option("--runs", "1"))
const scenarioName = option("--scenario", "all")
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("runs must be 1 through 10")
const scenarios = deepScenarios.filter(scenario => scenarioName === "all" || scenario.name === scenarioName)
if (scenarios.length === 0) throw new Error(`unknown scenario: ${scenarioName}`)
const models = argv.length === 0 ? ["minimax-m3", "gpt-5-mini", "glm-5.3"] : argv
const directory = process.env.EVAL_DIR === undefined ? mkdtempSync(join(tmpdir(), "berry-deep-")) : resolve(process.env.EVAL_DIR)
mkdirSync(directory, { recursive: true })
const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
const limits = { steps: 256, frameSteps: 24, timeoutMs: 900_000, maxOutput: 4096 }
let failed = false
// Each provider gets its own bounded queue; independent model suites can progress together.
const suites = await Promise.allSettled(models.map(async name => {
  for (let run = 1; run <= runs; run += 1) for (const scenario of scenarios) {
    const prefix = join(directory, `${encodeURIComponent(name)}-${scenario.name}-${run}`)
    const artifacts = { bundle: `${prefix}.bundle`, log: `${prefix}.jsonl`, trace: `${prefix}.trace.json`, summary: `${prefix}.summary.json` }
    const logger = new Logger("eval", new LogConfig("debug"), new StderrSink(artifacts.log))
    const diagnostics = new Diagnostics(logger, () => performance.now())
    const factory = new ModelFactory({ wire: WireDirectory.fromEnvironment(process.env), catalog, authority: () => ({ environment: process.env }), maxRequestBytes: 8 * 1024 * 1024, maxConcurrency: 8, maxAttempts: 2, timeoutMs: 120_000, fetch: globalThis.fetch, log: logger.channel("model") })
    const model = name === "scripted" ? { generate: async (context: Parameters<typeof scriptedDeep>[0]) => scriptedDeep(context) } : factory.create(name, { maxOutput: limits.maxOutput })
    const memory = volatileMemory()
    const prepared = prepareDeep(memory, scenario)
    const trace: Parameters<MachineObserver>[0][] = []
    const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 1_000_000, model: () => model,
      frameSteps: limits.frameSteps, yield: createHostYield(), clock: () => performance.now(),
      observe: event => { trace.push(event); diagnostics.observe(event) },
    })
    machine.start(prepared.bundle, prepared.argument)
    const started = performance.now()
    let executionError: string | undefined
    try { await machine.run(limits.steps, AbortSignal.timeout(limits.timeoutMs)) } catch (error) { executionError = errorMessage(error) }
    writeFileSync(artifacts.bundle, machine.export())
    writeFileSync(artifacts.trace, JSON.stringify(trace))
    const checked = checkDeep(memory, machine, trace, scenario)
    const summary = { model: name, scenario: scenario.name, run, ...checked, ok: checked.ok && executionError === undefined,
      executionError, milliseconds: performance.now() - started, generations: trace.filter(event => event.kind === "machine.model").length,
      diagnostics: diagnostics.summary(), limits, artifacts }
    writeFileSync(artifacts.summary, `${JSON.stringify(summary, null, 2)}\n`)
    console.log(JSON.stringify(summary))
    if (!summary.ok) failed = true
  }
}))
for (const suite of suites) if (suite.status === "rejected") { failed = true; console.error(errorMessage(suite.reason)) }
if (failed) process.exitCode = 1
