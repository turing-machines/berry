import assert from "node:assert/strict"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Diagnostics } from "../composition/diagnostics.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { importBundle } from "../memory/bundle.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { contextBytes } from "../processor/context-size.ts"
import type { Context, Generation } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { invocationAt, readEvent, requestId } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { reference } from "../processor/references.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { Logger, LogConfig, StderrSink, WireDirectory } from "../utils/log.ts"
import { evalValue } from "./eval-value.ts"
import { checkCompactionAnswer, compactionHistory, compactionScenarios, prepareCompaction } from "./compaction-workload.ts"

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
const selected = option("--scenario", "all")
const contextLimit = Number(option("--context-bytes", "36000"))
const windowOption = option("--window-bytes", "")
const windowLimit = windowOption === "" ? undefined : Number(windowOption)
const launch = option("--launch", "auto")
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("runs must be 1 through 10")
if (!Number.isSafeInteger(contextLimit) || contextLimit < 16_000 || contextLimit > 1_000_000) throw new Error("context bytes must be 16000 through 1000000")
if (windowLimit !== undefined && (!Number.isSafeInteger(windowLimit) || windowLimit < 8000 || windowLimit > contextLimit)) throw new Error("window bytes must be 8000 through the context limit")
if (launch !== "auto" && launch !== "manual") throw new Error("launch must be auto or manual")
const scenarios = compactionScenarios.filter(scenario => selected === "all" || scenario === selected)
if (scenarios.length === 0) throw new Error(`unknown scenario: ${selected}`)
const models = argv.length === 0 ? ["minimax-m3", "gpt-5-mini", "glm-5.3"] : argv
const directory = process.env.EVAL_DIR === undefined ? mkdtempSync(join(tmpdir(), "berry-compaction-eval-")) : resolve(process.env.EVAL_DIR)
mkdirSync(directory, { recursive: true })
const seed = ((source) => compileSeed(source, "shell", seedOffer(source)))(readSource(new URL("../seed", import.meta.url).pathname))
const catalog = ModelCatalog.fromText(readFileSync(new URL("../catalog/models.yaml", import.meta.url), "utf8"))
const limits = { contextBytes: contextLimit, windowBytes: windowLimit, launch, resultBytes: 4096, steps: 48, frameSteps: 16, timeoutMs: 300_000, requestTimeoutMs: 90_000, maxOutput: 8192 }
const json = (value: unknown) => JSON.stringify(value, (_key, held: unknown) => held instanceof Uint8Array ? { bytes: held.length } : held)
let failed = false

const suites = await Promise.allSettled(models.map(async name => {
  const logger = new Logger("eval", new LogConfig("debug"), new StderrSink(join(directory, `${encodeURIComponent(name)}.jsonl`)))
  const factory = name === "scripted" ? undefined : new ModelFactory({ catalog, authority: () => ({ environment: process.env }), maxConcurrency: 2, maxAttempts: 6, timeoutMs: limits.requestTimeoutMs, streamIdleMs: 60_000, maxRequestBytes: 8 * 1024 * 1024, fetch: globalThis.fetch, log: logger.channel("model"), wire: WireDirectory.fromEnvironment(process.env) })
  const providerModel = factory?.create(name, { maxOutput: limits.maxOutput })
  for (let run = 1; run <= runs; run += 1) for (const scenario of scenarios) {
    const prefix = join(directory, `${encodeURIComponent(name)}-${scenario}-${run}`)
    const artifacts = { bundle: `${prefix}.bundle`, contexts: `${prefix}.contexts.jsonl`, trace: `${prefix}.trace.json`, summary: `${prefix}.summary.json` }
    writeFileSync(artifacts.contexts, "")
    let memory = volatileMemory()
    const prepared = prepareCompaction(memory, seed, scenario)
    const diagnostics = new Diagnostics(logger, () => performance.now())
    const trace: Parameters<MachineObserver>[0][] = []
    const deadline = AbortSignal.timeout(limits.timeoutMs)
    const checkpoint = new AbortController()
    let machine: Machine
    let phase = 0
    let accepted = 0
    let phaseAcceptedAtStart = 0
    const acceptedPhases = new Set<number>()
    let querySent = false
    let correctionSent = false
    let checkpointTaken = false
    let recoveryForced = false
    let launched = false
    let manualPhase = -1
    let workerDone = false
    let realGenerations = 0
    let scriptedGenerations = 0
    const sourceEvents: Address[] = []
    const firstSources: Context[] = []
    const readerContexts: Context[] = []
    const observedCompactors = new Set<string>()
    const compacted = scenario !== "baseline"
    const makeMachine = (heads: VolatileHead) => new Machine({ memory, heads, resultBytes: limits.resultBytes, contextBytes: limits.contextBytes,
      ...(compacted ? { compaction: () => prepared.compact } : {}),
      frameSteps: limits.frameSteps, clock: () => performance.now(), deadlineAt: performance.now() + limits.timeoutMs, yield: createHostYield(),
      observe: event => {
        trace.push(event)
        diagnostics.observe(event)
        if (event.kind === "processor.result" && event.tool === prepared.worker.toString()) workerDone = true
        if (event.kind === "machine.compaction") {
          accepted += 1
          acceptedPhases.add(phase)
          if (phase === prepared.phases.length - 1 && !querySent) {
            querySent = true
            machine.input([{ kind: "text", text: prepared.query }])
          }
        }
      },
      model: (target, registers) => ({ generate: async (context, signal): Promise<Generation> => {
        const role = target.equals(prepared.compact) ? "compactor" : target.equals(prepared.worker) ? "worker" : "reader"
        const entry = { role, phase, request: context.request, head: registers.head.toString(), base: registers.base.toString(), projectionBytes: contextBytes(context) }
        appendFileSync(artifacts.contexts, `${json({ kind: "context", ...entry, context })}\n`)
        let controlled: Generation | undefined
        if (role === "compactor") {
          if (scenario === "recovery" && !recoveryForced) {
            recoveryForced = true
            controlled = { items: [], finishReason: "limit" }
          }
          if (!observedCompactors.has(context.request)) { observedCompactors.add(context.request); firstSources.push(context) }
          if (prepared.correction !== undefined && !correctionSent) {
            correctionSent = true
            machine.input([{ kind: "text", text: prepared.correction }])
          }
          if (scenario === "restart" && !checkpointTaken) {
            checkpointTaken = true
            checkpoint.abort(new Error("evaluation checkpoint before compactor dispatch"))
            throw checkpoint.signal.reason
          }
        } else if (role === "reader" && compacted) {
          if (scenario === "fanout" && !launched) {
            launched = true
            controlled = ScriptedModel.bundle({ tool: "compact", args: {} }, { tool: "worker", args: {} })
          } else if (launch === "manual" && manualPhase !== phase && accepted <= phaseAcceptedAtStart) {
            manualPhase = phase
            controlled = ScriptedModel.call("compact", {})
          } else if (accepted <= phaseAcceptedAtStart || phase < prepared.phases.length - 1 || (scenario === "fanout" && !workerDone)) controlled = ScriptedModel.say("Waiting for the requested background work.")
        }
        let generation: Generation
        if (controlled !== undefined) { scriptedGenerations += 1; generation = controlled }
        else if (name === "scripted") {
          scriptedGenerations += 1
          if (role === "compactor") generation = ScriptedModel.say(prepared.phases.slice(0, phase + 1).join("\n"))
          else if (role === "worker") generation = ScriptedModel.say('{"delta":37,"receipt":"W-903"}')
          else {
            readerContexts.push(context)
            const loaded = context.messages.some(message => message.role === "tool" && message.address === reference(prepared.artifact))
            generation = (scenario === "artifact" || scenario === "repeated") && !loaded
              ? ScriptedModel.call("load", { from: reference(prepared.artifact), start_byte: 5000, end_byte: 9096 })
              : ScriptedModel.say(JSON.stringify(prepared.expected))
          }
        } else {
          if (role === "reader") readerContexts.push(context)
          realGenerations += 1
          generation = await providerModel!.generate(context, signal)
        }
        appendFileSync(artifacts.contexts, `${json({ kind: "generation", ...entry, controlled: controlled !== undefined, generation })}\n`)
        return generation
      } }),
    })
    machine = makeMachine(new VolatileHead())
    machine.start(prepared.bundle, prepared.argument)
    const started = performance.now()
    let executionError: string | undefined
    try {
      for (phase = 0; phase < prepared.phases.length; phase += 1) {
        phaseAcceptedAtStart = accepted
        const remaining = (windowLimit ?? Math.floor(limits.contextBytes * (scenario === "fanout" || launch === "manual" ? 0.55 : 0.8))) - contextBytes(machine.compile()) - Buffer.byteLength(prepared.phases[phase]!)
        sourceEvents.push(machine.input([{ kind: "text", text: compactionHistory(prepared.phases[phase]!, Math.max(1024, remaining)) }]))
        if (!compacted) { querySent = true; machine.input([{ kind: "text", text: prepared.query }]) }
        try { await machine.run(limits.steps, scenario === "restart" && !checkpointTaken ? AbortSignal.any([checkpoint.signal, deadline]) : deadline) }
        catch (error) {
          if (!checkpoint.signal.aborted || scenario !== "restart" || (error !== checkpoint.signal.reason && !(error instanceof Error && error.name === "AbortError"))) throw error
          const replay = volatileMemory()
          const head = importBundle(replay, machine.export())
          memory = replay
          const heads = new VolatileHead()
          heads.compareExchange(undefined, head)
          machine = makeMachine(heads)
          machine.start()
          await machine.run(limits.steps, deadline)
        }
        if (compacted && accepted <= phaseAcceptedAtStart) break
      }
    } catch (error) { executionError = errorMessage(error) }
    const execution = machine.trace()
    const frames = execution.events.filter(({ event }) => event.kind === "frame" && invocationAt(memory, event.request, event.slot).tool.equals(prepared.compact))
    const results = execution.events.filter(({ event }) => event.kind === "result" && invocationAt(memory, event.request, event.slot).tool.equals(prepared.compact))
    const identities = frames.map(({ event }) => { assert.ok(event.kind === "frame"); return requestId(event.request, event.slot) })
    const delivered = results.map(({ event }) => { assert.ok(event.kind === "result"); return requestId(event.request, event.slot) })
    let replayError: string | undefined
    try {
      const replay = volatileMemory()
      const head = importBundle(replay, machine.export())
      assert.deepEqual(new Processor(replay, { resultBytes: limits.resultBytes }).compile(head), machine.compile())
      for (const address of sourceEvents) assert.deepEqual(replay.get(address)!.data(), memory.get(address)!.data())
    } catch (error) { replayError = errorMessage(error) }
    const ownLine = line(memory, machine.head, undefined, "computation")
    const baseIndex = ownLine.findIndex(entry => entry.address.equals(machine.registers.base))
    const final = readEvent(memory, machine.head)
    const answer = final.kind === "return" ? evalValue(memory, final.value) : null
    const semantic = checkCompactionAnswer(answer, prepared.expected)
    const loads = trace.filter(event => event.kind === "machine.tool.begin")
    const artifactLoads = loads.filter(event => {
      if (event.kind !== "machine.tool.begin") return false
      const args = decodeJson(memory.get(Address.parse(event.argument))!.data())
      return isJsonObject(args) && args.from === reference(prepared.artifact)
    }).length
    const mechanics = {
      terminal: machine.status === "terminal",
      compactions: compacted ? acceptedPhases.size === prepared.phases.length : accepted === 0,
      correspondences: delivered.length === identities.length && new Set(delivered).size === delivered.length && delivered.every(id => identities.includes(id)),
      oneOrigin: execution.events.filter(({ event }) => event.kind === "origin").length === 1,
      argumentsNotCopied: frames.every(({ event }) => { assert.ok(event.kind === "frame"); return JSON.stringify(decodeJson(memory.get(invocationAt(memory, event.request, event.slot).argument)!.data())) === "{}" }),
      sourceFrozen: prepared.correction === undefined || (firstSources[0] !== undefined && !firstSources[0].messages.some(message => message.content.some(part => part.kind === "text" && part.text.includes("NEW OPERATOR CORRECTION")))),
      prefixRemoved: !compacted || sourceEvents.every(address => ownLine.findIndex(entry => entry.address.equals(address)) < baseIndex),
      continuedAfterCompaction: readerContexts.length > 0 && (!compacted || accepted > 0),
      artifactLoaded: (scenario !== "artifact" && scenario !== "repeated") || artifactLoads > 0,
      replay: replayError === undefined,
    }
    const summary = { model: name, scenario, run, ok: executionError === undefined && Object.values(mechanics).every(Boolean) && semantic.ok,
      executionError, replayError, mechanics, semantic, accepted, compactorFrames: frames.length, artifactLoads, realGenerations, scriptedGenerations,
      milliseconds: performance.now() - started, compactions: trace.filter(event => event.kind === "machine.compaction"),
      rejections: trace.filter(event => event.kind === "processor.rejection"), executorFailures: trace.filter(event => event.kind === "machine.invocation.failure"),
      diagnostics: diagnostics.summary(), limits, artifacts }
    writeFileSync(artifacts.bundle, machine.export())
    writeFileSync(artifacts.trace, json(trace))
    writeFileSync(artifacts.summary, `${JSON.stringify(summary, null, 2)}\n`)
    console.log(JSON.stringify({ model: name, scenario, run, ok: summary.ok, mechanics, semantic: semantic.ok, accepted, realGenerations, milliseconds: summary.milliseconds, executionError, summary: artifacts.summary }))
    if (!summary.ok) failed = true
  }
}))
for (const suite of suites) if (suite.status === "rejected") { failed = true; console.error(errorMessage(suite.reason)) }
if (failed) process.exitCode = 1
