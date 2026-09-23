import assert from "node:assert/strict"
import test from "node:test"
import { Machine, type HeadStorage } from "../machine.ts"
import { World } from "../world/world.ts"
import { Understanding } from "../world/understanding.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { compileSeed, seedOffer, withReturns } from "../composition/seed.ts"
import { Reflection } from "../composition/reflection.ts"
import { responseSchema } from "../llmjson/index.ts"
import { readSource } from "../composition/source.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { classifierFrame, type Classifier, type Context, type Generation } from "../model.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { readEvent } from "../processor/record.ts"
import { Processor } from "../processor/processor.ts"
import { decodeJson, jsonObject, type Json } from "../utils/json.ts"
import { Conversation } from "../server/conversation.ts"

const entry = (source: string, claim = "Prefers concise summaries") => ({
  kind: "belief", claim, scope: "Routine status updates", basis: "stated", status: "active",
  evidence: [source], counterevidence: [], revisit: "The person requests a different level of detail",
})
const valueAt = (memory: Memory, ref: string) => jsonObject(decodeJson(memory.get(parseReference(ref, "test"))!.data()), "test")

async function fixture(options: {
  memory?: Memory; heads?: HeadStorage; entries?: number; valueBytes?: number; argument?: Json
  generate?: (name: string, context: Context, turn: number) => Promise<Generation>
  classifier?: Classifier
} = {}) {
  const memory = options.memory ?? volatileMemory(), heads = options.heads ?? new VolatileHead()
  let world!: World
  const understanding = new Understanding(memory, () => world, { entries: options.entries ?? 256, valueBytes: options.valueBytes ?? 65536 })
  const source = withReturns(readSource(new URL("../seed", import.meta.url).pathname), "reflection-update", responseSchema)
  const reflection = new Reflection(memory, () => world, understanding, () => target, 2000)
  const offered = seedOffer(source, [understanding, reflection])
  const target = importBundle(memory, compileSeed(source, "reflection-update", offered))
  const bundle = compileSeed(source, "chat", offered)
  const turns = new Map<string, number>()
  const machine = new Machine({ memory, heads, resultBytes: 16000, tools: [understanding, reflection], own: address => address.equals(target), model: target => {
    const program = readContextDescriptor(memory, target)
    if (program.questions && options.classifier) return classifierFrame(options.classifier, program.questions)
    return { generate: async context => {
      const turn = turns.get(program.name) ?? 0
      turns.set(program.name, turn + 1)
      return options.generate?.(program.name, context, turn) ?? ScriptedModel.say("Done")
    } }
  } })
  if (heads.read()) await machine.start()
  else await machine.start(bundle, appendValue(memory, options.argument ?? {}))
  world = new World(machine, { maxSteps: 24 })
  return { memory, heads, machine, world, understanding, turns, close: () => world.shutdown() }
}

test("understanding is passive, versioned and recoverable after compaction, export and restart", async t => {
  const f = await fixture(); t.after(f.close)
  await f.world.resume()
  const before = new Conversation(f.world).page().messages.length
  const source = reference(await f.world.accept([{ kind: "text", text: "Give me concise status updates." }], { wake: false }))
  const first = await f.understanding.revise({ expected: null, evidence: [source], changes: [{ key: "status-detail", entry: entry(source) }] })
  assert.equal(f.world.status, "terminal")
  assert.equal(f.turns.get("chat"), 1, "retention does not generate a reply")
  assert.equal(new Conversation(f.world).page().messages.length, before + 1, "only the person's input appears, not the snapshot")
  const correction = reference(await f.world.accept([{ kind: "text", text: "For failures include diagnostics." }], { wake: false }))
  const corrected = { ...entry(correction, "Include diagnostics for failed work"), scope: "Failure reports", counterevidence: [source] }
  const second = await f.understanding.revise({ expected: reference(first), evidence: [correction], changes: [{ key: "status-detail", entry: corrected }] })
  assert.equal(valueAt(f.memory, reference(second)).previous, reference(first))
  assert.deepEqual(valueAt(f.memory, reference(first)).entries, { "status-detail": entry(source) })
  const archived = await f.understanding.revise({ expected: reference(second), evidence: [correction], changes: [{ key: "status-detail", entry: null }] })
  assert.deepEqual(f.understanding.read(), { revision: reference(archived), entries: {} })
  const compacted = new Processor(f.memory, { resultBytes: 16000 }).setBase(f.world.head, f.world.head)
  const memory = volatileMemory(), head = importBundle(memory, exportBundle(f.memory, compacted))
  const heads = new VolatileHead()
  await heads.compareExchange(undefined, head)
  const cold = await fixture({ memory, heads }); t.after(cold.close)
  assert.deepEqual(cold.understanding.read(), f.understanding.read())
  assert.deepEqual(valueAt(memory, reference(first)).entries, { "status-detail": entry(source) })
  assert.ok(memory.get(parseReference(source, "source")))
  assert.ok(memory.get(parseReference(correction, "correction")))
  assert.equal(cold.turns.size, 0)
})

test("competing revisions cannot overwrite newer knowledge and a failed batch publishes nothing", async t => {
  const f = await fixture(); t.after(f.close)
  const source = reference(appendValue(f.memory, "Preference evidence"))
  const proposed = { expected: null, evidence: [source], changes: [{ key: "detail", entry: entry(source) }] }
  const outcomes = await Promise.allSettled([f.understanding.revise(proposed), f.understanding.revise({ ...proposed, changes: [{ key: "detail", entry: entry(source, "Another claim") }] })])
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1)
  assert.match(String((outcomes.find(result => result.status === "rejected") as PromiseRejectedResult).reason), /revision conflict/)
  const current = f.understanding.read(), head = f.world.head
  await assert.rejects(f.understanding.revise(proposed), /revision conflict/, "stale identical writes are refused too")
  await assert.rejects(f.understanding.revise({ expected: current.revision, evidence: [source], changes: [{ key: "another", entry: entry(source) }, { key: "missing", entry: null }] }), /does not exist/)
  assert.ok(f.world.head.equals(head))
  assert.deepEqual(f.understanding.read(), current)
  const unchanged = await f.understanding.revise({ ...proposed, expected: current.revision })
  assert.equal(reference(unchanged), current.revision, "equal contents do not mint another snapshot")
})

test("understanding enforces evidence, intention shape, batch identity and host bounds before publication", async t => {
  const f = await fixture({ entries: 1, valueBytes: 2048 }); t.after(f.close)
  const source = reference(appendValue(f.memory, "An actual source"))
  const revise = (changes: readonly { key: string; entry: Json }[], evidence = [source]) => f.understanding.revise({ expected: f.understanding.read().revision, evidence, changes })
  const first = await revise([{ key: "detail", entry: entry(source) }])
  const head = f.world.head
  await assert.rejects(revise([{ key: "second", entry: entry(source) }]), /at most 1/)
  await assert.rejects(revise([{ key: "detail", entry: { ...entry(source), evidence: [] } }]), /understanding revision/)
  await assert.rejects(revise([{ key: "detail", entry: entry(source) }], []), /understanding revision/)
  await assert.rejects(revise([{ key: "detail", entry: { ...entry(source), kind: "intention" } }]), /understanding revision/)
  await assert.rejects(revise([{ key: "detail", entry: { ...entry(source), cue: "Tomorrow", action: "Notify" } }]), /understanding revision/)
  await assert.rejects(revise([{ key: "detail", entry: entry(source) }, { key: "detail", entry: null }]), /each key once/)
  await assert.rejects(revise([{ key: "detail", entry: { ...entry(source), claim: "a".repeat(1600), scope: "b".repeat(800) } }]), /exceeds 2048/)
  await assert.rejects(revise([{ key: "detail", entry: entry(`sha256:${"0".repeat(64)}`) }]), /does not stand/)
  assert.ok(f.world.head.equals(head))
  assert.equal(f.understanding.read().revision, reference(first))
  const intention = { ...entry(source, "Prepare for the presentation"), kind: "intention", cue: "A draft is available", action: "Offer a rehearsal" }
  await revise([{ key: "detail", entry: null }, { key: "rehearsal", entry: intention }])
  assert.deepEqual(f.understanding.read().entries, { rehearsal: intention })
  assert.equal(f.world.sessions({ ended: true }).length, 1, "an intention starts no session")
  assert.equal(f.turns.size, 0, "an intention starts no model")
})

test("reflection loads sources and commits a structured proposal without model-selected reads or writes", async t => {
  const memory = volatileMemory(), source = reference(appendValue(memory, "For status updates, give me only the essentials."))
  let f: Awaited<ReturnType<typeof fixture>>
  let classified = 0
  f = await fixture({ memory, argument: { source }, classifier: { classify: async state => {
    classified++
    assert.match(JSON.stringify(state), /only the essentials/)
    return { answers: { review: { type: "noul", noul: 0.9 } } }
  } }, generate: async (name, context, turn) => {
    if (name === "chat") {
      if (turn === 0) return ScriptedModel.call("reflection-signal", { observations: [{ source, text: "For status updates, give me only the essentials." }], current: "" })
      if (turn === 1) return ScriptedModel.call("reflect", { evidence: [source] })
      assert.doesNotMatch(JSON.stringify(context.messages), /"error"/)
      return ScriptedModel.say("I will keep status updates concise.")
    }
    assert.equal(name, "reflection-update")
    assert.ok(!context.tools.some(tool => ["timer", "send", "exec", "task"].includes(tool.name)), "reflection offers only understanding and graph operations")
    assert.match(JSON.stringify(context), /only the essentials/)
    if (turn === 0) return ScriptedModel.say("Saved")
    assert.match(JSON.stringify(context.messages), /rejection|schema|JSON/)
    return ScriptedModel.say(JSON.stringify({ operations: [{ op: "set", path: ["status-detail"], value: entry(source) }], reason: "Retain the preference from the supplied evidence." }))
  } }); t.after(f.close)
  await f.world.resume()
  assert.equal(f.world.status, "terminal")
  assert.equal(classified, 1)
  assert.deepEqual(f.understanding.read().entries, { "status-detail": entry(source) })
  assert.equal(f.turns.get("reflection-update"), 2, "malformed final text is corrected inside the recorded routine")
  assert.equal(f.world.sessions({ ended: true }).length, 2, "the host runs one private recorded reflection")
  const current = parseReference(f.understanding.read().revision!, "snapshot")
  let cursor = f.world.head, publications = 0
  for (;;) {
    const event = readEvent(memory, cursor)
    if (event.kind === "origin") break
    if (event.kind === "input" && event.origin?.via === "host:understanding") {
      publications++
      assert.equal(event.wake, false)
      assert.ok(event.content.some(part => part.kind === "data" && part.address.equals(current)))
    }
    cursor = event.kind === "frame" ? event.request : event.predecessor
  }
  const cold = volatileMemory(), head = importBundle(cold, f.world.export())
  const processor = new Processor(cold, { resultBytes: 16000 })
  assert.equal(processor.status(head), "terminal")
  assert.equal(publications, 1)
})
