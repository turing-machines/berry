import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { errorMessage } from "../utils/errors.cjs"
import { Logger, LogConfig, StderrSink, WireDirectory } from "../utils/log.ts"
import { checkDeep } from "./deep-check.ts"
import { scriptedDeep } from "./deep-scripted.ts"
import { prepareResult, resultScenarios } from "./result-workload.ts"

const environment = new URL("../../.env", import.meta.url)
if (existsSync(environment)) loadEnvFile(environment)
const models = process.argv.slice(2)
if (models.length === 0) models.push("minimax-m3", "gpt-5-mini", "glm-5.3")
const runs = Number(process.env.EVAL_RUNS ?? 3)
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("EVAL_RUNS must be 1 through 10")
const directory = process.env.EVAL_DIR === undefined ? mkdtempSync(join(tmpdir(), "berry-results-")) : resolve(process.env.EVAL_DIR)
mkdirSync(directory, { recursive: true })
const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
let failed = false
const suites = await Promise.allSettled(models.map(async name => {
  for (let run = 1; run <= runs; run += 1) for (const scenario of resultScenarios) {
    const prefix = join(directory, `${name}-${scenario.name}-${run}`)
    const logger = new Logger("eval", new LogConfig("debug"), new StderrSink(`${prefix}.jsonl`))
    const factory = new ModelFactory({ wire: WireDirectory.fromEnvironment(process.env), catalog, authority: () => ({ environment: process.env }), maxRequestBytes: 8 * 1024 * 1024, maxConcurrency: 4, maxAttempts: 2, timeoutMs: 120_000, fetch: globalThis.fetch, log: logger.channel("model") })
    const model = name === "scripted" ? { generate: async (context: Parameters<typeof scriptedDeep>[0]) => scriptedDeep(context) } : factory.create(name, { maxOutput: 4096 })
    const fixture = await prepareResult(scenario)
    const memory = volatileMemory()
    const head = importBundle(memory, fixture.bundle)
    const heads = new VolatileHead()
    heads.compareExchange(undefined, head)
    const trace = [...fixture.trace]
    let generations = 0
    const parent = { generate: async (...args: Parameters<typeof model.generate>) => {
      generations += 1
      if (generations === 1) writeFileSync(`${prefix}.context.json`, JSON.stringify(args[0], null, 2))
      return model.generate(...args)
    } }
    const machine = new Machine({ memory, heads, resultBytes: 1_000_000, frameSteps: 24, clock: () => performance.now(),
      model: (_target, registers) => registers.frame === undefined ? parent : fixture.child, observe: event => trace.push(event) })
    await machine.start()
    let executionError: string | undefined
    const started = performance.now()
    try { await machine.run(48, AbortSignal.timeout(240_000)) } catch (error) { executionError = errorMessage(error) }
    const checked = checkDeep(memory, machine, trace, scenario)
    const summary = { model: name, scenario: scenario.name, run, ...checked, ok: checked.ok && executionError === undefined,
      executionError, milliseconds: performance.now() - started, parentGenerations: generations, parentOnly: true }
    writeFileSync(`${prefix}.bundle`, machine.export())
    writeFileSync(`${prefix}.trace.json`, JSON.stringify(trace))
    writeFileSync(`${prefix}.summary.json`, JSON.stringify(summary, null, 2) + "\n")
    console.log(JSON.stringify(summary))
    if (!summary.ok) failed = true
  }
}))
for (const suite of suites) if (suite.status === "rejected") { failed = true; console.error(errorMessage(suite.reason)) }
if (failed) process.exitCode = 1
