import { errorMessage } from "../utils/errors.cjs"
import { parseJson } from "../utils/parse-json.cjs"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { setImmediate as yieldTurn } from "node:timers/promises"
import { FileHead, FileStorage } from "../adapters/file-storage.ts"
import { createHostYield } from "../adapters/host-yield.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { VolatileStorage } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine, type MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import type { Model } from "../processor/model.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { checkStress } from "./fanout-check.ts"
import { stressJobs } from "./stress-workload.ts"
import { evalValue, resultMessages, pendingCalls } from "./eval-value.ts"

const count = Number(process.env["EVAL_WORKERS"] ?? 100)
const durable = process.argv.includes("--durable")
const beforeCommit = process.argv.includes("--before-commit")
const crashAfter = Number(process.env["EVAL_CRASH_AFTER"] ?? 0)
const crashSelections = Number(process.env["EVAL_CRASH_SELECTIONS"] ?? 0)
const timeoutMs = Number(process.env["EVAL_TIMEOUT_MS"] ?? 900_000)
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("EVAL_TIMEOUT_MS must be a positive integer")
if (!Number.isSafeInteger(count) || count < 1 || count > 1_000) throw new Error("EVAL_WORKERS must be from 1 through 1000")
if (!Number.isSafeInteger(crashAfter) || crashAfter < 0 || crashAfter >= count || (crashAfter > 0 && !durable)) throw new Error("EVAL_CRASH_AFTER requires durable storage and a cut below the worker count")
if (!Number.isSafeInteger(crashSelections) || crashSelections < 0 || crashSelections > count * 4 || (crashSelections > 0 && (!durable || crashAfter > 0))) throw new Error("EVAL_CRASH_SELECTIONS requires durable storage, a positive cut up to four times the worker count, and no join cut")
if (beforeCommit && crashSelections === 0) throw new Error("--before-commit requires EVAL_CRASH_SELECTIONS")
const directory = process.env["EVAL_DIR"] === undefined ? mkdtempSync(join(tmpdir(), "berry-mechanics-")) : resolve(process.env["EVAL_DIR"])
mkdirSync(directory, { recursive: true })
const started = performance.now()
const cpuStarted = process.cpuUsage()
const delay = monitorEventLoopDelay({ resolution: 10 })
delay.enable()
const counts: Record<string, number> = {}
const memory = new Memory(durable ? new FileStorage(join(directory, "blocks")) : new VolatileStorage(), (event) => { counts[event.kind] = (counts[event.kind] ?? 0) + 1 })
const heads = durable ? new FileHead(directory) : new VolatileHead()
const restored = heads.read() !== undefined
const trace: (MachineTrace | ProcessorTrace)[] = []
const decode = (address: string) => {
  const block = memory.get(Address.parse(address.slice(7)))
  assert.ok(block !== undefined)
  return evalValue(memory, block.address) as Record<string, unknown>
}
const model: Model = { generate: async (context, signal) => {
  await yieldTurn(undefined, signal === undefined ? {} : { signal })
  const first = context.messages.find(message => message.role === "user")?.content[0]
  assert.ok(first?.kind === "text")
  const argument = parseJson(first.text.slice("Execute this invocation using your instructions.\n\nArgument: ".length).split("\n")[0]!) as { jobs?: { id: string; task: string }[]; id?: string; task?: string }
  if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
  const results = resultMessages(context)
  if (argument.jobs !== undefined) {
    if (results.length === 0) return ScriptedModel.bundle(...argument.jobs.map((job) => ({ tool: "worker", args: job })))
    const values = results.map((result) => decode(result.address))
    return ScriptedModel.say(JSON.stringify({ results: results.map((result) => result.address), total: values.reduce((sum, result) => sum + Number(result["value"]), 0) }))
  }
  if (results.length === 0) return ScriptedModel.call("load", { from: argument.task! })
  const records = decode(results[0]!.address)["records"] as { state: string; quantity: number; unitCents: number }[]
  let value = 0
  for (const record of records) if (record.state === "paid" && record.quantity > 0) value += record.quantity * record.unitCents
  return ScriptedModel.say(JSON.stringify({ id: argument.id!, value }))
} }
let completed = 0
let selections = 0
const machine = new Machine({ memory, heads, resultBytes: 1_000_000, model: () => model, yield: createHostYield(), observe: (event) => {
  trace.push(event)
  if (beforeCommit && event.kind === "processor.select" && ++selections >= crashSelections) {
    writeFileSync(join(directory, "crash.json"), JSON.stringify({ head: heads.read()?.toString(), unpublished: event.selection, completed, selections, count, beforeCommit, milliseconds: performance.now() - started }))
    process.kill(process.pid, "SIGKILL")
  }
  if (event.kind === "processor.join") completed += 1
  if (!beforeCommit && event.kind === "machine.head" && event.transition === "selection") selections += 1
  if (!beforeCommit && event.kind === "machine.head" && ((crashAfter > 0 && completed >= crashAfter) || (crashSelections > 0 && selections >= crashSelections))) {
    writeFileSync(join(directory, "crash.json"), JSON.stringify({ head: event.after, completed, selections, count, milliseconds: performance.now() - started }))
    process.kill(process.pid, "SIGKILL")
  }
  if (event.kind === "processor.join" && completed % 100 === 0) console.log(JSON.stringify({ event: "progress", completed, milliseconds: performance.now() - started }))
} })
const bundle = compileSeed(readSource(new URL("../tests/fixtures/stress", import.meta.url).pathname), "main")
const initial = restored ? machine.start() : (() => {
  const jobs = stressJobs(memory, count)
  return machine.start(bundle, appendValue(memory, { jobs }))
})()
let error: string | undefined
try { await machine.run(count * 4 + 64, AbortSignal.timeout(timeoutMs)) } catch (caught) {
  error = errorMessage(caught)
}
const runMs = performance.now() - started
const cpu = process.cpuUsage(cpuStarted)
delay.disable()
const runCounts = { ...counts }
const report = checkStress(memory, machine, initial.tag, trace)
assert.equal(report.jobCount, count, "restored workload must match EVAL_WORKERS")
const priorCrash = join(directory, "crash.json")
let exportError: string | undefined
try { writeFileSync(join(directory, "execution.bundle"), machine.export()) } catch (caught) {
  exportError = errorMessage(caught)
}
const summary = {
  scenario: "mechanics", model: "scripted", durable, restored, ...report, ok: report.ok && error === undefined && exportError === undefined,
  ...(exportError === undefined ? {} : { exportError }),
  limits: { timeoutMs, maxSteps: count * 4 + 64 },
  ...(error === undefined ? {} : { error }), runMs, milliseconds: performance.now() - started,
  cpuMs: (cpu.user + cpu.system) / 1_000, peakRssKiB: process.resourceUsage().maxRSS,
  eventLoop: { p99Ms: delay.percentile(99) / 1e6, maxMs: delay.max / 1e6 }, counts: runCounts,
  generations: trace.filter((event) => event.kind === "machine.model").length,
  ...(existsSync(priorCrash) ? { priorCrash: parseJson(readFileSync(priorCrash, "utf8")) as unknown } : {}),
}
writeFileSync(join(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`)
console.log(JSON.stringify(summary))
if (!summary.ok) process.exitCode = 1
