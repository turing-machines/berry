import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { appendValue, reference } from "../processor/invocation.ts"
import type { Model } from "../processor/model.ts"
import { checkRecursion } from "../scripts/recursion-check.ts"

const bundle = compileSeed(readSource(new URL("./fixtures/recursion", import.meta.url).pathname), "main")

const recursiveModel = (variant = "normal"): Model => ({ generate: async (context) => {
  const first = context.messages.find(message => message.role === "user")?.content[0]
  assert.ok(first?.kind === "text")
  const argument = JSON.parse(first.text.slice("Execute this invocation using your instructions.\n\nArgument: ".length).split("\n")[0]!) as { self: string; n: number }
  assert.ok(context.addresses.includes(argument.self.slice("sha256:".length)), "self must remain visible in every clean frame")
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
    const result = context.messages.find((message) => message.role === "tool" && message.call === call.id)
    assert.ok(result?.role === "tool")
    assert.deepEqual(call.args, { tool: argument.self, argument: { self: argument.self, n: argument.n - 1 } })
    const presented = result.content[0]
    assert.ok(presented?.kind === "data")
    assert.equal(presented.mediaType, "application/json")
    assert.equal(`sha256:${presented.address}`, result.address)
    value = argument.n * Number(parseJson(new TextDecoder().decode(presented.data)))
  }
  if (variant === "wrong" && argument.n === 4) value += 1
  return { finishReason: "tool", items: [{ kind: "text", text: `Computed factorial for ${argument.n}: ${value}.` }, { kind: "call", tool: "return", arguments: { value: variant === "numeric-string" ? String(value) : value } }] }
} })

test("runtime self recursion preserves visibility, returns values and survives Bundle restoration", async () => {
  const memory = volatileMemory()
  const target = importBundle(memory, bundle)
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: () => recursiveModel() })
  const initial = machine.start(bundle, appendValue(memory, { self: reference(target), n: 8 }))
  await assert.rejects(machine.run(3), /exceeded 3 processor steps/)
  assert.equal(machine.status, "waiting")

  const restoredMemory = volatileMemory()
  const head = importBundle(restoredMemory, machine.export())
  const heads = new VolatileHead()
  assert.ok(heads.compareExchange(undefined, head))
  const restored = new Machine({ memory: restoredMemory, heads, resultBytes: 10_000, model: () => recursiveModel() })
  restored.start()
  await restored.run(32)
  const report = checkRecursion(restoredMemory, restored, initial.tag, [], 8)
  assert.equal(report.ok, true, JSON.stringify(report))
  assert.equal(report.value, 40_320)
  assert.equal(report.maxDepth, 8)
  assert.equal(report.recursiveCalls, 8)
  assert.ok(report.frames.every((frame) => frame.target === target.toString()))
})

test("recursion eval accepts extra reads and prose, rejects wrong arithmetic and a nonrecursive shortcut", async () => {
  for (const variant of ["normal", "read", "numeric-string", "wrong", "direct"]) {
    const memory = volatileMemory()
    const target = importBundle(memory, bundle)
    const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: () => recursiveModel(variant) })
    const initial = machine.start(bundle, appendValue(memory, { self: reference(target), n: 4 }))
    await machine.run(32)
    const report = checkRecursion(memory, machine, initial.tag, [], 4)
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
  const initial = machine.start(bundle, appendValue(memory, { self: reference(target), n: 0 }))
  await machine.run(2)
  const report = checkRecursion(memory, machine, initial.tag, [], 0)
  assert.equal(report.ok, true)
  assert.equal(report.value, 1)
  assert.equal(report.maxDepth, 0)
})
