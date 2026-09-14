import { errorMessage } from "../utils/errors.cjs"
import { parseJson } from "../utils/parse-json.cjs"
import assert from "node:assert/strict"
import type { Machine, MachineTrace } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { parseReference } from "../processor/references.ts"
import { readContextDescriptor, routinesOf } from "../processor/context-descriptor.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import { invocationAt, isInvocation, readEvent, requestId } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { stressExpected } from "./stress-workload.ts"
import { evalValue } from "./eval-value.ts"

export const fanoutJobs = Object.freeze(Array.from({ length: 10 }, (_, index) => Object.freeze({ id: `job-${index + 1}`, n: index + 1 })))
const sorted = <T extends { id: string }>(values: readonly T[]): T[] => [...values].sort((left, right) => left.id.localeCompare(right.id))

// These interpretations belong to this arithmetic task's oracle. They do not
// rewrite Memory or impose a representation on the LLM's intermediate values.
const jsonValue = (value: unknown): unknown => {
  for (let depth = 0; depth < 4 && typeof value === "string"; depth += 1) {
    try { value = parseJson(value) as unknown } catch { break }
  }
  return value
}

const numericValue = (value: unknown): number => {
  const held = typeof value === "string" && value.trim() !== "" ? Number(value) : value
  assert.ok(typeof held === "number" && Number.isFinite(held), "result must express a finite number")
  return held
}

export const checkFanout = (memory: Memory, machine: Machine, sessid: Address, trace: readonly (MachineTrace | ProcessorTrace)[]) => {
  const checks: Record<string, Readonly<{ ok: boolean; error?: string }>> = {}
  const check = (name: string, run: () => void): void => {
    try { run(); checks[name] = { ok: true } } catch (error) {
      checks[name] = { ok: false, error: errorMessage(error) }
    }
  }
  const read = (address: Address): unknown => {
    const block = memory.get(address)
    assert.ok(block !== undefined)
    return evalValue(memory, address)
  }
  const object = (value: unknown): Record<string, unknown> => {
    value = jsonValue(value)
    for (let depth = 0; depth < 8 && value !== null && typeof value === "object" && !Array.isArray(value) && !("id" in value) && !("total" in value); depth += 1) {
      const fields = Object.values(value)
      const objects = fields.filter(field => field !== null && typeof field === "object" && !Array.isArray(field))
      if (objects.length !== 1 || fields.some(Array.isArray)) break
      value = objects[0]
    }
    assert.ok(value !== null && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>
  }
  const resultValue = (value: unknown) => {
    const record = object(typeof value === "string" && value.startsWith("sha256:") ? read(parseReference(value, "result")) : value)
    assert.equal(typeof record["id"], "string")
    return { id: record["id"] as string, value: numericValue(record["value"]) }
  }
  const origin = readEvent(memory, sessid)
  assert.equal(origin.kind, "origin")
  if (origin.kind !== "origin") throw new Error("fanout origin is missing")
  const input = object(read(origin.argument))
  assert.ok(Array.isArray(input["jobs"]))
  const jobs = input["jobs"].map(object)
  const ledger = jobs.some((job) => "task" in job)
  const expected = ledger
    ? stressExpected(memory, jobs.map((job) => ({ id: String(job["id"]), task: String(job["task"]) })))
    : jobs.map((job) => ({ id: String(job["id"]), value: Number(job["n"]) ** 2 }))
  const expectedTotal = expected.reduce((sum, result) => sum + result.value, 0)
  const matches = (argument: Record<string, unknown>, job: Record<string, unknown>): boolean => argument["id"] === job["id"] && (ledger ? argument["task"] === job["task"] : Number(argument["n"]) === Number(job["n"]))
  const worker = routinesOf(memory, readContextDescriptor(memory, origin.target)).find((address) => readContextDescriptor(memory, address).name === "worker")
  assert.ok(worker !== undefined)
  const events = machine.trace().events
  const rootLine = line(memory, machine.head)
  const batches = rootLine.flatMap(({ address, event }) => {
    if (event.kind !== "output") return []
    const calls = event.items.filter(isInvocation).flatMap((call, slot) => call.tool.equals(worker) ? [{ request: requestId(address, slot), argument: object(read(call.argument)) }] : [])
    return calls.length === 0 ? [] : [{ request: address.toString(), calls }]
  })
  const calls = batches.flatMap((batch) => batch.calls)
  const callIds = new Set(calls.map((call) => call.request))
  const frames = events.flatMap(({ address, event }) => event.kind === "frame" && callIds.has(requestId(event.request, event.slot)) ? [{ address: address.toString(), request: requestId(event.request, event.slot) }] : [])
  let total: unknown
  let artifact: string | undefined
  let results: ReturnType<typeof resultValue>[] = []
  check("terminal", () => {
    assert.equal(machine.status, "terminal")
    assert.ok(machine.registers.sessid.equals(sessid))
  })
  check("aggregate", () => {
    const terminal = readEvent(memory, machine.head)
    assert.equal(terminal.kind, "return")
    if (terminal.kind !== "return") return
    artifact = terminal.value.toString()
    const aggregate = object(read(terminal.value))
    total = numericValue(aggregate["total"])
    const held = jsonValue(aggregate["results"])
    const entries = Array.isArray(held) ? held : object(held)["item"]
    assert.ok(Array.isArray(entries), "aggregate must contain its job results")
    results = entries.map(resultValue)
    assert.deepEqual(sorted(results), sorted(expected))
    assert.equal(total, expectedTotal)
  })
  check("distinctJobsInOneBatch", () => {
    assert.ok(jobs.length > 0 && new Set(jobs.map((job) => job["id"])).size === jobs.length)
    assert.ok(batches.some((batch) => jobs.every((job) => batch.calls.some((call) => matches(call.argument, job)))), `one native batch must dispatch all ${jobs.length} jobs to the same worker Address`)
  })
  check("separateFrames", () => {
    assert.equal(frames.length, calls.length)
    assert.equal(new Set(frames.map((frame) => frame.address)).size, calls.length)
    assert.deepEqual(frames.map((frame) => frame.request).sort(), [...callIds].sort())
  })
  // Workers are intermediate computations: main may normalize or repair their
  // outputs. Only the final aggregate has a required value schema.
  const workerResults = rootLine.flatMap(({ event }) => {
    if (event.kind !== "result" || !callIds.has(requestId(event.request, event.slot))) return []
    const request = requestId(event.request, event.slot)
    const argument = object(read(invocationAt(memory, event.request, event.slot).argument))
    const job = jobs.find((job) => matches(argument, job))
    const wanted = expected.find((result) => result.id === job?.["id"])
    try {
      const returned = object(read(event.value))
      const value = returned["value"]
      const numericString = typeof value === "string" && /^\d+$/.test(value)
      return [{ request, job: argument["id"], value, numericString, correct: wanted !== undefined && returned["id"] === wanted.id && (typeof value === "number" || numericString) && Number(value) === wanted.value }]
    } catch {
      return [{ request, job: argument["id"], value: null, numericString: false, correct: false }]
    }
  })
  check("resultsExactlyOnce", () => {
    const requests = events.flatMap(({ address, event }) => event.kind === "output" ? event.items.filter(isInvocation).map((_, slot) => requestId(address, slot)) : [])
    const returned = events.flatMap(({ event }) => event.kind === "result" ? [requestId(event.request, event.slot)] : [])
    assert.deepEqual(returned.sort(), requests.sort())
  })
  const active = new Set<string>()
  let peakWorkerGenerations = 0
  for (const event of trace) {
    if (event.kind === "machine.model" && event.target === worker.toString()) active.add(event.head)
    if (event.kind === "machine.model.end" || event.kind === "machine.model.failed") active.delete(event.head)
    peakWorkerGenerations = Math.max(peakWorkerGenerations, active.size)
  }
  return {
    ok: Object.values(checks).every((check) => check.ok), checks, jobCount: jobs.length, expectedTotal, total, results, artifact,
    mechanicsOk: ["terminal", "separateFrames", "resultsExactlyOnce"].every((name) => checks[name]?.ok === true),
    parallelismOk: checks["distinctJobsInOneBatch"]?.ok === true,
    artifactOk: checks["aggregate"]?.ok === true,
    worker: worker.toString(), workerCalls: calls.length, workerFrames: frames.length, workerResults,
    batchWidths: batches.map((batch) => batch.calls.length), peakWorkerGenerations,
    completionOrder: rootLine.flatMap(({ event }) => event.kind === "result" && callIds.has(requestId(event.request, event.slot)) ? [object(read(invocationAt(memory, event.request, event.slot).argument))["id"]] : []),
    signals: {
      rejections: trace.filter((event) => event.kind === "processor.rejection").length,
      executorFailures: trace.filter((event) => event.kind === "machine.invocation.failure").length,
      outputLimits: trace.filter((event) => event.kind === "machine.model.end" && event.finishReason === "limit").length,
      workerNumericStrings: workerResults.filter((result) => result.numericString).length,
      workerValueDeviations: workerResults.filter((result) => !result.correct).length,
    },
  }
}

/** Stress acceptance measures machine integrity and exercised load; quality stays visible. */
export const checkStress = (...args: Parameters<typeof checkFanout>) => {
  const report = checkFanout(...args)
  return { ...report, ok: report.mechanicsOk && report.parallelismOk }
}
