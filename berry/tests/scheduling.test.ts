import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { ModelScheduler } from "../adapters/models/model-scheduler.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import type { Context, Model } from "../model.ts"

const context = (request: string): Context => ({ request, system: "", messages: [], tools: [], addresses: [] })

test("provider admission is bounded, FIFO, cancellable, and releases failed slots", async () => {
  const pool = new ModelScheduler(2)
  const entered: string[] = []
  const release = new Map<string, () => void>()
  let active = 0
  let peak = 0
  const model: Model = { generate: async (input) => {
    entered.push(input.request)
    peak = Math.max(peak, ++active)
    await new Promise<void>((resolve) => release.set(input.request, resolve))
    active -= 1
    if (input.request === "a") throw new Error("provider failed")
    return ScriptedModel.say(input.request)
  } }
  const abort = new AbortController()
  const a = assert.rejects(pool.generate(model, context("a")), /provider failed/)
  const b = pool.generate(model, context("b"))
  const cancelled = assert.rejects(pool.generate(model, context("cancelled"), abort.signal), /cancelled/)
  const c = pool.generate(model, context("c"))
  const d = pool.generate(model, context("d"))
  await setImmediate()
  assert.deepEqual(entered, ["a", "b"])
  abort.abort(new Error("cancelled"))
  await cancelled
  release.get("a")!()
  await a
  await setImmediate()
  assert.deepEqual(entered, ["a", "b", "c"])
  release.get("b")!()
  await b
  await setImmediate()
  assert.deepEqual(entered, ["a", "b", "c", "d"])
  release.get("c")!()
  release.get("d")!()
  await Promise.all([c, d])
  assert.equal(peak, 2)
  await assert.rejects(pool.generate(model, context("never"), abort.signal), /cancelled/)
  assert.throws(() => new ModelScheduler(0), /positive integer/)
})

test("host admission gives each queued pass a host turn and survives cancellation", async () => {
  const yieldHost = createHostYield()
  const order: string[] = []
  const first = yieldHost().then(() => { order.push("first"); void setImmediate().then(() => order.push("host")) })
  const cancelled = assert.rejects(yieldHost(AbortSignal.abort(new Error("cancelled"))), /cancelled/)
  const last = yieldHost().then(() => order.push("last"))
  await Promise.all([first, cancelled, last])
  assert.deepEqual(order, ["first", "host", "last"])
})
