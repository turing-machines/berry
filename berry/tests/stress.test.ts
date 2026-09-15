import assert from "node:assert/strict"
import { evalValue, resultMessages, pendingCalls, argumentOf } from "../scripts/eval-value.ts"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { VolatileStorage, volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Memory } from "../memory/memory.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { reference, resolveReference } from "../processor/references.ts"
import { encodeJson } from "../utils/json.ts"
import type { Generation, Model } from "../model.ts"
import { checkFanout, checkStress } from "../scripts/fanout-check.ts"
import { stressExpected, stressJobs } from "../scripts/stress-workload.ts"

test("a repeating invalid worker exhausts its own budget without aborting its caller or sibling", async () => {
  const memory = volatileMemory()
  const jobs = stressJobs(memory, 2)
  const trace: Parameters<MachineObserver>[0][] = []
  const bundle = compileSeed(readSource(new URL("./fixtures/stress", import.meta.url).pathname), "main")
  const worker: Model = { generate: async (context) => {
    const first = context.messages.find(message => message.role === "user")!.content[0]!
    assert.ok(first.kind === "text")
    const argument = argumentOf(context) as { id: string }
    return argument.id === "job-1"
      ? ScriptedModel.call("load", { from: `sha256:${"f".repeat(64)}` })
      : ScriptedModel.say(JSON.stringify({ id: argument.id, value: 0 }))
  } }
  const main: Model = { generate: async (context) => {
    if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
    const results = resultMessages(context)
    if (results.length === 0) return ScriptedModel.bundle(...jobs.map((job) => ({ tool: "worker", args: job })))
    assert.equal(results.length, 2)
    const values = results.map((result) => JSON.parse(new TextDecoder().decode(memory.get(Address.parse(result.address.slice(7)))!.data())) as Record<string, unknown>)
    assert.equal(values.filter((value) => typeof value["error"] === "string" && /^frame .* \(worker\) ended at its limit of 3 generations in this run without a return: its last generation was rejected \(/.test(value["error"])).length, 1)
    return ScriptedModel.say(JSON.stringify({ results: results.map((result) => result.address), total: 0 }))
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), frameSteps: 3, resultBytes: 10_000, model: (target) => readContextDescriptor(memory, target).name === "worker" ? worker : main, observe: (event) => trace.push(event) })
  const initial = (await machine.start(bundle, memory.append(encodeJson({ jobs }), jobs.map((job) => Address.parse(job.task.slice(7))))))
  await machine.run(16)
  const report = checkStress(memory, machine, initial.sessid, trace)
  assert.equal(report.ok, true)
  assert.equal(report.signals.rejections, 4, "the last word is asked again, once: the worker's third rejection is forgiven and its fourth ends it")
  assert.equal(report.signals.executorFailures, 1)
  assert.equal(trace.filter((event) => event.kind === "machine.model").length, 9)
})

test("ledger oracle excludes void and nonpositive rows and retains integer cents", () => {
  const memory = volatileMemory()
  const task = memory.append(encodeJson({ records: [
    { state: "paid", quantity: 3, unitCents: 17 },
    { state: "void", quantity: 6, unitCents: 101 },
    { state: "paid", quantity: 0, unitCents: 85 },
    { state: "paid", quantity: -2, unitCents: 37 },
    { state: "paid", quantity: 2, unitCents: 99 },
  ] }), [])
  assert.deepEqual(stressExpected(memory, [{ id: "example", task: reference(task) }]), [{ id: "example", value: 249 }])
  assert.throws(() => stressJobs(memory, 1_001), /1 through 1000/)
})

test("one hundred identical workers read distinct ledgers and join after reverse completion", { timeout: 60_000 }, async () => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), (event) => { if (event.kind === "memory.get") reads += 1 })
  const jobs = stressJobs(memory, 100)
  const bundle = compileSeed(readSource(new URL("./fixtures/stress", import.meta.url).pathname), "main")
  const trace: Parameters<MachineObserver>[0][] = []
  const loaded = new Set<string>()
  const pending: (() => void)[] = []
  const worker: Model = { generate: async (context) => {
    const first = context.messages.find(message => message.role === "user")?.content[0]
    assert.ok(first?.kind === "text")
    const job = argumentOf(context) as { id: string; task: string }
    assert.ok(resolveReference(context.addresses, job.task) !== undefined, "the task the window spells short is visible")
    if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
    const results = resultMessages(context)
    if (results.length === 0) return ScriptedModel.call("load", { from: job.task })
    assert.equal(results.length, 1)
    assert.equal(results[0]!.address, reference(resolveReference(context.addresses, job.task)!))
    loaded.add(job.id)
    const block = memory.get(Address.parse(results[0]!.address.slice(7)))!
    const { records } = JSON.parse(new TextDecoder().decode(block.data())) as { records: { state: string; quantity: number; unitCents: number }[] }
    let value = 0
    for (const record of records) if (record.state === "paid" && record.quantity > 0) value += record.quantity * record.unitCents
    return new Promise<Generation>((resolve) => {
      pending.push(() => resolve(ScriptedModel.say(JSON.stringify({ id: job.id, value }))))
      if (pending.length === jobs.length) pending.pop()!()
    })
  } }
  const main: Model = { generate: async (context) => {
    if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
    const results = resultMessages(context)
    if (results.length === 0) return ScriptedModel.bundle(...jobs.map((job) => ({ tool: "worker", args: job })))
    assert.equal(results.length, jobs.length)
    const total = results.reduce((sum, result) => {
      return sum + (evalValue(memory, Address.parse(result.address.slice(7))) as { value: number }).value
    }, 0)
    return ScriptedModel.say(JSON.stringify({ results: results.map((result) => result.address), total }))
  } }
  // This witness measures 100-worker scheduling; its window includes each call's explicit provenance.
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, contextBytes: 512 * 1024, model: (target) => readContextDescriptor(memory, target).name === "worker" ? worker : main, observe: (event) => {
    trace.push(event)
    if (event.kind === "processor.join") pending.pop()?.()
  } })
  const argument = memory.append(encodeJson({ jobs }), jobs.map((job) => Address.parse(job.task.slice(7))))
  const initial = (await machine.start(bundle, argument))
  reads = 0
  await machine.run(400)
  // Async completion permits a fresh parent decision after every arrival. Each
  // decision must reverify its visible history; bound work by delivered history,
  // not by the old barrier's single aggregation turn. Index-only bounds have
  // their own corruption and wide-request witnesses.
  const projectedMessages = trace.reduce((sum, event) => sum + (event.kind === "machine.model" ? event.turn : 0), 0)
  // Addressed content and exact call operands also stand and are reverified at each observation.
  assert.ok(reads < jobs.length * 200 + projectedMessages * 18, `execution reread ${reads} Blocks for ${projectedMessages} projected messages`)
  const report = checkFanout(memory, machine, initial.sessid, trace)
  assert.equal(report.ok, true, JSON.stringify(report.checks))
  assert.equal(loaded.size, 100)
  assert.equal(report.workerFrames, 100)
  assert.equal(report.peakWorkerGenerations, 100)
  assert.deepEqual(report.batchWidths, [100])
  assert.deepEqual(report.completionOrder, jobs.map((job) => job.id).reverse())
  assert.equal(trace.filter((event) => event.kind === "machine.tool.begin").length, 100)
})

test("a hundred-worker batch contains one executor failure and drains cancellation before resuming", { timeout: 60_000 }, async () => {
  for (const scenario of ["failure", "cancellation"]) {
    const memory = volatileMemory()
    const jobs = stressJobs(memory, 100)
    const bundle = compileSeed(readSource(new URL("./fixtures/stress", import.meta.url).pathname), "main")
    const trace: Parameters<MachineObserver>[0][] = []
    const cancellation = new AbortController()
    let started = 0
    let drained = 0
    let resume = false
    const worker: Model = { generate: async (context, signal) => {
      const first = context.messages.find(message => message.role === "user")?.content[0]
      assert.ok(first?.kind === "text")
      const job = argumentOf(context) as { id: string }
      if (!resume) {
        started += 1
        if (scenario === "cancellation") {
          assert.ok(signal !== undefined)
          try {
            await new Promise<never>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true })
              if (started === 100) queueMicrotask(() => cancellation.abort(new Error("cancelled workload")))
            })
          } finally { drained += 1 }
        }
        if (job.id === "job-17") throw new Error("injected worker failure")
      }
      return ScriptedModel.say(JSON.stringify({ id: job.id, value: 0 }))
    } }
    const main: Model = { generate: async (context) => {
      if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
      const results = resultMessages(context)
      if (results.length === 0) return ScriptedModel.bundle(...jobs.map((job) => ({ tool: "worker", args: job })))
      assert.equal(results.length, 100)
      return ScriptedModel.say(JSON.stringify({ results: results.map((result) => result.address), total: 0 }))
    } }
    const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, contextBytes: 512 * 1024, model: (target) => readContextDescriptor(memory, target).name === "worker" ? worker : main, observe: (event) => trace.push(event) })
    const initial = (await machine.start(bundle, memory.append(encodeJson({ jobs }), jobs.map((job) => Address.parse(job.task.slice(7))))))
    if (scenario === "cancellation") {
      await assert.rejects(machine.run(250, cancellation.signal), /cancelled workload/)
      assert.equal(started, 100)
      assert.equal(drained, 100)
      assert.ok(machine.status === "waiting" || machine.status === "ready")
      resume = true
    }
    await machine.run(400)
    const report = checkStress(memory, machine, initial.sessid, trace)
    assert.equal(report.ok, true, JSON.stringify(report.checks))
    assert.equal(report.artifactOk, false, "synthetic worker values do not define stress success")
    assert.equal(report.workerFrames, 100)
    assert.equal(report.signals.executorFailures, scenario === "failure" ? 1 : 0)
    assert.equal(trace.filter((event) => event.kind === "processor.join").length, scenario === "failure" ? 99 : 100)
  }
})
