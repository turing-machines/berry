import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import type { Address } from "../memory/address.ts"
import { decisionFrame, type Context, type Decision } from "../model.ts"
import { AlgorithmicCompaction, DecisionCompaction, SummaryCompaction } from "../processor/compaction.ts"
import { isObservation } from "../processor/compile.ts"
import { contextDescriptorData, readContextDescriptor, routinesOf } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent, requestId } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { decodeJson } from "../utils/json.ts"

const options = { resultBytes: 8192 }
const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(new TextEncoder().encode(`${name}: do the work.`), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object", additionalProperties: false, properties: {} } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const words = (context: Context): string => context.messages.filter(message => !isObservation(message)).flatMap(message => message.content.map(part => part.kind === "text" ? part.text : "")).join("\n")
const systemOf = (context: Context): string => context.system.split(":")[0]!

test("a fold is an event of the record: its entries name results by request and slot with the head each keeps, its mechanism is data", () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const processor = new Processor(memory, options)
  const origin = processor.origin(root, appendValue(memory, {}))
  const stepped = processor.step(processor.state(origin), ScriptedModel.call("store", { value: "x".repeat(2000) }))
  const call = processor.state(stepped).tools[0]!
  let head = processor.result(stepped, call.request, call.slot, appendValue(memory, "y".repeat(3000)))
  const before = processor.compile(head)
  assert.match(words(before), /yyyy/)
  head = processor.fold(head, [{ request: call.request, slot: call.slot, head: 12 }], "test")
  const event = readEvent(memory, head)
  assert.ok(event.kind === "fold")
  assert.equal(event.by, "test")
  assert.deepEqual(event.entries.map(entry => [requestId(entry.request, entry.slot), entry.head]), [[requestId(call.request, call.slot), 12]])
  const after = processor.compile(head)
  assert.doesNotMatch(words(after), /y{13}/, "the window shows the head")
  assert.match(words(after), /Result folded to its first 12 characters; the whole, \d+ bytes, stands at sha256:[0-9a-f]+; load reads it/)
  assert.match(words(after), /yyyyyyyyyyyy/)
  assert.throws(() => processor.fold(head, [], "test"), /at least one result/)
  const cold = volatileMemory()
  const restored = importBundle(cold, exportBundle(memory, head))
  assert.match(words(new Processor(cold, options).compile(restored)), /Result folded to its first 12 characters/, "the fold survives export and restart")
})

const BIG = 5000
/** A frame that loads four big values named by its argument: four big results in the window, a generation apart,
 * with small calls, as a run that reads files and pages does. */
const reel = (memory: Memory, keep: number): { addresses: Address[]; argument: Address; reel: ReturnType<typeof ScriptedModel.call>[] } => {
  const values = ["A", "B", "C", "D"].map((letter, index) => `${index === keep ? "KEEP " : ""}${letter.repeat(BIG)}`)
  const addresses = values.map(value => appendValue(memory, value))
  return { addresses, argument: appendValue(memory, { blocks: addresses.map(address => reference(address)) }), reel: addresses.map(address => ScriptedModel.call("load", { from: reference(address) })) }
}

test("the rule alone folds older big results to their heads under pressure, writes no note, and load brings a folded result back whole", { timeout: 15_000 }, async () => {
  const memory = volatileMemory()
  const root = descriptor(memory, "root")
  const { addresses, argument, reel: loads } = reel(memory, -1)
  const contexts: Context[] = []
  const scripted = new ScriptedModel([...loads, ScriptedModel.call("load", { from: reference(addresses[0]!) }), ScriptedModel.say("done")])
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 24_000,
    compactors: () => [new AlgorithmicCompaction({ keepRecent: 1, minBytes: 1000, head: 40 })],
    model: () => ({ generate: async context => { contexts.push(context); return scripted.generate(context) } }) })
  await machine.start(exportBundle(memory, root), argument)
  await machine.run(24)
  assert.equal(machine.status, "terminal")
  const folds = machine.trace().events.filter(({ event }) => event.kind === "fold")
  assert.ok(folds.length >= 1, "pressure folded")
  assert.ok(folds.every(({ event }) => event.kind === "fold" && event.by === "algorithm"))
  assert.ok(!machine.trace().events.some(({ event }) => event.kind === "output" && event.source === "machine"), "the rule starts no frame")
  const last = contexts.at(-1)!
  assert.match(words(last), /Result folded to its first 40 characters/)
  const loaded = words(last).match(/A{1000,}/g) ?? []
  assert.ok(loaded.length >= 1, "the load made after the fold brought A back whole into the window")
  assert.ok(words(contexts[contexts.length - 2]!).length < 30_000)
})

test("a decision model asked the seed's fold questions keeps what still matters verbatim, folds the rest, and folds its own answers; the ladder tries it before the rule and the summary", { timeout: 20_000 }, async () => {
  const memory = volatileMemory()
  const seed = importBundle(memory, ((source) => compileSeed(source, "main", seedOffer(source)))(readSource(new URL("../seed", import.meta.url).pathname)))
  const routines = routinesOf(memory, readContextDescriptor(memory, seed))
  const fold = routines.find(address => readContextDescriptor(memory, address).name === "compact-fold")!
  const compact = routines.find(address => readContextDescriptor(memory, address).name === "compact-summary")!
  const program = readContextDescriptor(memory, fold)
  assert.deepEqual(Object.keys(program.questions!).sort(), ["call_matters", "result_verbatim"])
  assert.deepEqual(program.tools, [])
  const root = descriptor(memory, "root", [fold, compact])
  const { addresses, argument, reel: loads } = reel(memory, 1)
  const asked: Array<{ state: unknown }> = []
  const decision: Decision = { decide: async (state, questions) => {
    asked.push({ state })
    assert.deepEqual(Object.keys(questions).sort(), ["call_matters", "result_verbatim"])
    const candidate = (state as { input: { candidate: { result: { head: string } } } }).input.candidate
    const keep = candidate.result.head.includes("KEEP")
    return { answers: { call_matters: { type: "noul", noul: 0.8 }, result_verbatim: { type: "noul", noul: keep ? 0.9 : 0.1 } }, usage: { input: 300, output: 40, model: "typesafe/jev-1.13" } }
  } }
  const scripted = new ScriptedModel([...loads, ScriptedModel.say("done")])
  let summaries = 0
  const parents: Context[] = []
  const observed: string[] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), ...options, contextBytes: 30_000,
    compactors: () => [new DecisionCompaction(fold, { keepRecent: 1, minBytes: 1000, head: 40, batch: 12, threshold: 0.5 }, [compact]), new AlgorithmicCompaction({ keepRecent: 1, minBytes: 1000, head: 40 }, [compact], [fold]), new SummaryCompaction(compact)],
    observe: event => { if (event.kind === "machine.fold") observed.push(`fold:${event.by}`); if (event.kind === "machine.compaction.start") observed.push(`start:${event.by}`) },
    model: target => target.equals(fold) ? decisionFrame(decision, program.questions!) : ({ generate: async context => {
      if (systemOf(context) !== "root") { summaries += 1; return ScriptedModel.say("a note") }
      parents.push(context)
      return scripted.generate(context)
    } }) })
  await machine.start(exportBundle(memory, root), argument)
  await machine.run(40)
  assert.equal(machine.status, "terminal")
  assert.ok(asked.length >= 2, "the decision model was asked once per candidate")
  const state = asked[0]!.state as { context: string; input: { goal: string; recent: unknown[]; candidate: { call: string; tool: string; result: { head: string; bytes: number }; age: number } } }
  assert.match(state.context, /offered for folding/)
  assert.equal(state.input.candidate.tool, "load")
  assert.ok(state.input.candidate.result.bytes >= BIG)
  const folds = machine.trace().events.flatMap(({ event }) => event.kind === "fold" && event.by === "decision" ? [event] : [])
  assert.ok(folds.length >= 1, "the decision's fold stands in the record")
  assert.ok(folds.some(event => event.entries.some(entry => entry.head === 40)), "a result the model let go folds to its head, since its call still matters")
  assert.ok(folds.every(event => event.entries.some(entry => entry.head === 0)), "every fold folds the answers themselves")
  assert.equal(observed[0], "start:decision", "the ladder asks the decision model first")
  assert.ok(observed.indexOf("fold:decision") < (observed.indexOf("start:summary") === -1 ? Infinity : observed.indexOf("start:summary")), "the summary, the dearest rung, comes after the decision's fold when it comes at all")
  const seen = parents.map(words).find(text => /Result folded to its first 40 characters/.test(text))
  assert.ok(seen !== undefined, "the parent saw a folded result")
  assert.match(seen!, /KEEP B{1000,}/, "the result the model kept stands whole")
  assert.doesNotMatch(seen!, /A{1000,}/, "a result the model let go stands as its head; only the launch notice glimpses it")
  assert.match(seen!, /Result folded: \d+ bytes stand at/, "the answers folded themselves to their addresses")
  assert.ok(summaries <= 1, "at most one summary, after the folds")
  void addresses
  const batch = machine.trace().events.find(({ event }) => event.kind === "output" && event.source === "machine")
  assert.ok(batch !== undefined && batch.event.kind === "output" && batch.event.items.length >= 2, "the candidates were asked in one batch")
  const answer = machine.trace().events.find(({ event }) => event.kind === "return" && event.usage?.model === "typesafe/jev-1.13")
  assert.ok(answer !== undefined, "a decision is a return with the road's usage, priced as a generation is")
  const value = answer!.event.kind === "return" ? decodeJson(memory.get(answer!.event.value)!.data()) : undefined
  assert.ok(value !== undefined)
})
