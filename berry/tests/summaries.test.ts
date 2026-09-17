import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { Timers } from "../world/timers.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { Summaries } from "../composition/summaries.ts"

const NOW = Date.parse("2026-09-17T12:00:00Z")
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = [], skills: readonly Address[] = []) => {
  const system = memory.append(Buffer.from(name), skills)
  const edges = edgeSet([system, ...tools, ...skills])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const until = async (condition: () => boolean) => {
  for (let n = 0; n < 1000; n++) { if (condition()) return; await tick() }
  throw new Error("condition timed out")
}

test("a summary is an obligation the host sets for now: the kind's routine runs in its own frame on the fixed source, and its result comes back to the root", async t => {
  const memory = volatileMemory(), heads = new VolatileHead()
  let world!: World, now = NOW
  const callbacks = new Set<() => void>()
  const timers = new Timers(memory, () => world, { now: () => now, later: callback => { callbacks.add(callback); return () => { callbacks.delete(callback) } }, fault: () => {} }, { entries: 128, valueBytes: 65536 })
  const recordingSummary = descriptor(memory, "recording-summary")
  const callSummary = descriptor(memory, "call-summary")
  // recording-summary stands among the root's tools; call-summary behind a skill the root's text names.
  const skill = descriptor(memory, "perception-work", [callSummary])
  const root = descriptor(memory, "root", [appendValue(memory, timers.definition), recordingSummary], [skill])
  const turns: Readonly<{ name: string; context: Context }>[] = []
  const machine = new Machine({ memory, heads, resultBytes: 16000, tools: [timers], model: target => ({ generate: async context => {
    const name = readContextDescriptor(memory, target).name
    turns.push({ name, context })
    if (name === "recording-summary") return ScriptedModel.say(`Summary of ${context.argument?.text ?? "?"}`)
    return ScriptedModel.say(/Summary of/.test(JSON.stringify(context.messages)) ? "Here is your summary." : "Done")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  world = new World(machine, { maxSteps: 20 })
  t.after(() => world.shutdown())
  const summaries = new Summaries(memory, timers, () => root, () => new Date(now).toISOString())
  assert.equal(summaries.routine("recording-summary")?.toString(), recordingSummary.toString())
  assert.equal(summaries.routine("call-summary")?.toString(), callSummary.toString(), "a routine behind a named skill is found too")
  assert.equal(summaries.routine("root"), undefined, "the root is no routine of itself")
  assert.equal(summaries.routine("absent"), undefined)
  const source = appendValue(memory, { status: "closed", count: 2 })
  const session = reference(appendValue(memory, { call: "fixture" }))
  await summaries.of("recording-summary")(source, { session })
  const pending = timers.pending()
  assert.equal(pending.length, 1)
  assert.equal(pending[0]!.at, new Date(now).toISOString())
  timers.start()
  for (const callback of [...callbacks]) callback()
  await until(() => turns.some(turn => turn.name === "recording-summary"))
  const frame = turns.find(turn => turn.name === "recording-summary")!
  const named = JSON.parse(frame.context.argument!.text) as { source: string }
  assert.ok(reference(source).startsWith(named.source) && named.source.length >= 19, "the routine reads the fixed source the host named, in the window's own spelling")
  assert.equal(JSON.parse(frame.context.argument!.text).session.length >= 19, true, "what else the owner named rides along")
  // The root reads the invocation the machine initiated and its result in its own window; the transcript never.
  const words = (context: Context) => context.messages.flatMap(message => message.content.flatMap(part => part.kind === "text" ? [part.text] : [])).join("\n")
  await until(() => turns.some(turn => turn.name === "root" && /Summary of/.test(words(turn.context))))
  const reply = turns.find(turn => turn.name === "root" && /Summary of/.test(words(turn.context)))!
  assert.match(words(reply.context), /Machine initiated these invocations/, "the root reads it as an invocation the machine initiated, with its result")
  assert.equal(timers.pending().length, 0)
  await until(() => !world.busy)
  const none = new Summaries(memory, timers, () => undefined, () => new Date(now).toISOString())
  await none.of("call-summary")(source)
  assert.equal(timers.pending().length, 0, "without a root there is no routine and no obligation")
})
