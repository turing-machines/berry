import { canonicalized, resolveReference } from "../processor/references.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import type { Model } from "../model.ts"
import { checkRecursion } from "../scripts/recursion-check.ts"
import { presentedResult, resultMessages, argumentOf } from "../scripts/eval-value.ts"

const bundle = compileSeed(readSource(new URL("./fixtures/recursion", import.meta.url).pathname), "main")

const recursiveModel = (variant = "normal"): Model => ({ generate: async (context) => {
  const first = context.messages.find(message => message.role === "user")?.content[0]
  assert.ok(first?.kind === "text")
  const argument = argumentOf(context) as { self: string; n: number }
  assert.ok(resolveReference(context.addresses, argument.self) !== undefined, "self must remain visible in every clean frame")
  const calls = context.messages.flatMap((message) => message.role === "assistant" ? message.calls ?? [] : [])
  if (variant === "read" && calls.length === 0) return ScriptedModel.call("load", { from: argument.self })
  const call = calls.find((call) => call.tool === "call")
  if (argument.n > 0 && variant !== "direct" && call === undefined) {
    return ScriptedModel.call("call", { tool: argument.self, argument: { self: argument.self, n: argument.n - 1 } })
  }
  let value = 1
  if (variant === "direct") {
    for (let factor = 2; factor <= argument.n; factor += 1) value *= factor
  } else if (call !== undefined) {
    const result = resultMessages(context).find(message => message.call === call.id)
    if (result === undefined) return { items: [], finishReason: "stop" }
    assert.deepEqual(JSON.parse(canonicalized(context.addresses, JSON.stringify(call.args))), { tool: argument.self, argument: { self: argument.self, n: argument.n - 1 } })
    const presented = presentedResult(result)
    assert.ok(typeof presented.content === "string")
    value = argument.n * Number(parseJson(presented.content))
  }
  if (variant === "wrong" && argument.n === 4) value += 1
  return ScriptedModel.say(JSON.stringify(variant === "numeric-string" ? String(value) : value))
} })

test("runtime self recursion preserves visibility, returns values and survives Bundle restoration", async () => {
  const memory = volatileMemory()
  const target = importBundle(memory, bundle)
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: () => recursiveModel() })
  const initial = (await machine.start(bundle, appendValue(memory, { self: reference(target), n: 8 })))
  await machine.run(3)
  assert.equal(machine.status, "waiting", "the step cap pauses the run with its work standing")

  const restoredMemory = volatileMemory()
  const head = importBundle(restoredMemory, machine.export())
  const heads = new VolatileHead()
  assert.ok(heads.compareExchange(undefined, head))
  const restored = new Machine({ memory: restoredMemory, heads, resultBytes: 10_000, model: () => recursiveModel() })
  await restored.start()
  await restored.run(32)
  const report = checkRecursion(restoredMemory, restored, initial.sessid, [], 8)
  assert.equal(report.ok, true, JSON.stringify(report))
  assert.equal(report.value, 40_320)
  assert.equal(report.maxDepth, 8)
  assert.equal(report.recursiveCalls, 8)
  assert.ok(report.frames.every((frame) => frame.target === target.toString()))
})

test("recursion eval accepts extra reads and numeric strings, rejects wrong arithmetic and a nonrecursive shortcut", async () => {
  for (const variant of ["normal", "read", "numeric-string", "wrong", "direct"]) {
    const memory = volatileMemory()
    const target = importBundle(memory, bundle)
    const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: () => recursiveModel(variant) })
    const initial = (await machine.start(bundle, appendValue(memory, { self: reference(target), n: 4 })))
    await machine.run(32)
    const report = checkRecursion(memory, machine, initial.sessid, [], 4)
    assert.equal(report.ok, ["normal", "read", "numeric-string"].includes(variant), JSON.stringify(report))
    assert.equal(report.checks["factorial"]?.ok, variant !== "wrong")
    assert.equal(report.checks["recursionExercised"]?.ok, variant !== "direct")
    assert.equal(report.checks["resultsExactlyOnce"]?.ok, true)
  }
})

test("the zero factorial terminates without opening a recursive frame", async () => {
  const memory = volatileMemory()
  const target = importBundle(memory, bundle)
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: () => recursiveModel() })
  const initial = (await machine.start(bundle, appendValue(memory, { self: reference(target), n: 0 })))
  await machine.run(2)
  const report = checkRecursion(memory, machine, initial.sessid, [], 0)
  assert.equal(report.ok, true)
  assert.equal(report.value, 1)
  assert.equal(report.maxDepth, 0)
})
