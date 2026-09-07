import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { createHostYield } from "../adapters/host-yield.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { encodeJson } from "../utils/json.ts"
import type { Generation, Model } from "../processor/model.ts"
import { isObservation } from "../processor/model.ts"
import { checkFanout, checkStress, fanoutJobs } from "../scripts/fanout-check.ts"
import { evalValue, resultMessages, pendingCalls } from "../scripts/eval-value.ts"

const bundle = compileSeed(readSource(new URL("./fixtures/fanout", import.meta.url).pathname), "main")

const evaluate = async (variant: string) => {
  const burst = variant === "burst" || variant === "host-burst"
  let turn = 0
  let watching = variant === "host-burst"
  const stepTurns: number[] = []
  const tick = async (): Promise<void> => { while (watching) { await setImmediate(); turn += 1 } }
  const ticking = tick()
  const memory = volatileMemory()
  const trace: Parameters<MachineObserver>[0][] = []
  const started: string[] = []
  const pending: (() => void)[] = []
  const worker: Model = { generate: async (context) => {
    const first = context.messages.find(message => message.role === "user")?.content[0]
    assert.ok(first?.kind === "text")
    const job = JSON.parse(first.text.slice("Execute this invocation using your instructions.\n\nArgument: ".length).split("\n")[0]!) as { id: string; n: number }
    assert.equal(context.messages.filter(message => !isObservation(message)).length, 1, "each worker starts in its own clean frame")
    started.push(job.id)
    const value = ["worker-string", "wrapped-results"].includes(variant) ? String(job.n * job.n) : variant === "repaired-worker" && job.n === 1 ? 0 : job.n * job.n
    const result = ScriptedModel.say(JSON.stringify({ id: job.id, value }))
    if (variant === "sequential") return result
    return new Promise<Generation>((resolve) => {
      pending.push(() => resolve(result))
      // No worker can finish until all ten have started. Release the last first;
      // each observed join releases the next, making arrival order unambiguous.
      if (pending.length === fanoutJobs.length) {
        if (burst) void setImmediate().then(() => { for (const release of pending.splice(0).reverse()) release() })
        else pending.pop()!()
      }
    })
  } }
  const main: Model = { generate: async (context) => {
    if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
    const results = resultMessages(context)
    if (results.length < fanoutJobs.length) {
      const jobs = variant === "sequential" ? fanoutJobs.slice(results.length, results.length + 1) : fanoutJobs
      return ScriptedModel.bundle(...jobs.map((job) => ({ tool: "worker", args: job })))
    }
    assert.equal(started.length, 10, "main resumes with every worker complete")
    const values = [...results].reverse().map((result) => {
      if (!["inline", "worker-string", "repaired-worker", "json-text"].includes(variant)) return result.address
      const block = memory.get(Address.parse(result.address.slice(7)))
      assert.ok(block !== undefined)
      const returned = evalValue(memory, block.address) as { id: string; value: number | string }
      const job = fanoutJobs.find((job) => job.id === returned.id)!
      return { id: returned.id, value: variant === "repaired-worker" ? job.n * job.n : Number(returned.value) }
    })
    const aggregate = { results: variant === "missing" ? values.slice(1) : variant === "wrapped-results" ? { item: values } : values, total: variant === "wrong-total" ? 386 : variant === "wrapped-results" ? "385" : 385 }
    const returned = ScriptedModel.say(JSON.stringify(variant === "json-text" ? JSON.stringify(aggregate) : aggregate))
    return { ...returned, items: [{ kind: "text", text: "All assigned jobs are complete; results are in a different order.\n" }, ...returned.items] }
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, ...(burst ? { yield: variant === "host-burst" ? createHostYield() : () => setImmediate() } : {}), model: (target) => readContextDescriptor(memory, target).name === "worker" ? worker : main, observe: (event) => {
    trace.push(event)
    if (event.kind === "processor.step.begin") stepTurns.push(turn)
    if (event.kind === "processor.join") pending.pop()?.()
  } })
  const initial = machine.start(bundle, memory.append(encodeJson({ jobs: fanoutJobs }), []))
  try { await machine.run(32) } finally { watching = false; await ticking }
  if (variant === "host-burst") assert.equal(new Set(stepTurns).size, stepTurns.length, "host I/O runs between every simultaneous Model response application")
  const stress = checkStress(memory, machine, initial.tag, trace)
  assert.equal(stress.ok, variant !== "sequential", "stress measures integrity and load independently of model arithmetic")
  assert.equal(stress.artifactOk, !["wrong-total", "missing"].includes(variant))
  return checkFanout(memory, machine, initial.tag, trace)
}

test("ten invocations of one worker run concurrently in separate frames and join by identity", { timeout: 5_000 }, async () => {
  const report = await evaluate("references")
  assert.equal(report.ok, true, JSON.stringify(report))
  assert.equal(report.total, 385)
  assert.equal(report.workerFrames, 10)
  assert.equal(report.peakWorkerGenerations, 10)
  assert.deepEqual(report.batchWidths, [10])
  assert.deepEqual(report.completionOrder, fanoutJobs.map((job) => job.id).reverse())
})

test("a burst of completions retains arrival order while the parent yields to I/O", async () => {
  for (const variant of ["burst", "host-burst"]) {
    const report = await evaluate(variant)
    assert.equal(report.ok, true)
    assert.deepEqual(report.completionOrder, fanoutJobs.map((job) => job.id).reverse())
  }
})

test("fanout eval accepts reordered or repaired results and rejects sequential execution or wrong aggregates", { timeout: 5_000 }, async () => {
  for (const variant of ["inline", "worker-string", "wrapped-results", "json-text", "repaired-worker", "sequential", "wrong-total", "missing"]) {
    const report = await evaluate(variant)
    const correct = !["wrong-total", "missing"].includes(variant)
    assert.equal(report.ok, correct && variant !== "sequential", JSON.stringify(report))
    assert.equal(report.checks["aggregate"]?.ok, correct)
    assert.equal(report.checks["distinctJobsInOneBatch"]?.ok, variant !== "sequential")
    assert.equal(report.signals.workerNumericStrings, ["worker-string", "wrapped-results"].includes(variant) ? 10 : 0)
    assert.equal(report.signals.workerValueDeviations, variant === "repaired-worker" ? 1 : 0)
    assert.equal(report.checks["resultsExactlyOnce"]?.ok, true)
  }
})
