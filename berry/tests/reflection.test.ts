import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { Understanding } from "../world/understanding.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import { Reflection } from "../composition/reflection.ts"
import { ReflectionObserver } from "../composition/reflection-observer.ts"
import { attributedSources, episodes, passage } from "../composition/reflection-evidence.ts"
import { compileSeed, seedOffer, withReturns } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { responseSchema } from "../llmjson/index.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { appendValue } from "../processor/invocation.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { canonicalized, reference } from "../processor/references.ts"
import { readEvent } from "../processor/record.ts"
import { classifierFrame, type Context } from "../model.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { decodeJson, type Json } from "../utils/json.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"

type Packet = { expected: string | null; prepared: { input: { state: Record<string, Json>; observation: { source: string; role: string; text: string }[] } } }
const packet = (context: Context) => parseJson(canonicalized(context.addresses, context.argument!.text), { repair: false }) as Packet
const claim = (source: string, text = "Interested in AI agents", extra: Record<string, Json> = {}): Json => ({ kind: "belief", claim: text, scope: "Technical conversations", basis: "stated", status: "active", evidence: [source], counterevidence: [], revisit: "The person changes this preference", ...extra })
const proposal = (source: string, text?: string, extra?: Record<string, Json>) => ({ operations: [{ op: "set", path: ["interest"], value: claim(source, text, extra) }], reason: "The observations warrant updating this contextual claim." })
const unchanged = { operations: [], reason: "The observations do not change the current understanding." }
const until = async (ready: () => boolean) => {
  for (let n = 0; n < 1000; n++) { if (ready()) return; await delay(5) }
  throw new Error("reflection did not settle")
}
async function fixture(options: {
  generate?: (input: Packet, turn: number) => Promise<Json>
  review?: number
  memory?: Memory
  head?: Address
  timeoutMs?: number
} = {}) {
  const memory = options.memory ?? volatileMemory(), heads = new VolatileHead()
  if (options.head !== undefined) await heads.compareExchange(undefined, options.head)
  let world!: World
  const understanding = new Understanding(memory, () => world, { entries: 256, valueBytes: 65536 })
  const reflection = new Reflection(memory, () => world, understanding, () => target, options.timeoutMs ?? 2000)
  const source = withReturns(readSource(new URL("../seed", import.meta.url).pathname), "reflection-update", responseSchema)
  const offered = seedOffer(source, [understanding, reflection])
  const target = importBundle(memory, compileSeed(source, "reflection-update", offered))
  const signal = importBundle(memory, compileSeed(source, "reflection-signal", offered))
  const voice = importBundle(memory, compileSeed(source, "voice", offered))
  const chat = compileSeed(source, "chat", offered)
  let reviews = 0, classifications = 0
  const contexts: Context[] = [], prepared: Packet[] = []
  const machine = new Machine({ memory, heads, resultBytes: 64 * 1024, tools: [understanding, reflection],
    background: address => ["chat", "voice"].includes(readContextDescriptor(memory, address).name) ? understanding.portrait() : undefined,
    own: address => address.equals(target) || address.equals(signal),
    model: address => {
      if (address.equals(signal)) return classifierFrame({ classify: async () => {
        classifications++
        return { answers: { review: { type: "noul", noul: options.review ?? 0.9 } } }
      } }, readContextDescriptor(memory, signal).questions!)
      return { generate: async context => {
        if (address.equals(target)) {
          const input = packet(context)
          prepared.push(input)
          return ScriptedModel.say(JSON.stringify(await options.generate?.(input, reviews++) ?? unchanged))
        }
        contexts.push(context)
        return address.equals(voice) ? { items: [], finishReason: "yield" as const } : ScriptedModel.say("Here is the requested explanation.")
      } }
    },
  })
  if (options.head !== undefined) await machine.start()
  else await machine.start(chat, appendValue(memory, {}))
  world = new World(machine, { maxSteps: 80 })
  const observer = new ReflectionObserver(memory, () => world, reflection, address => {
    const name = readContextDescriptor(memory, address).name
    return name === "chat" || name === "voice" ? name : undefined
  }, signal, undefined, 4, 1000)
  const records = new RecordedValues(memory, "host:reflection-observer")
  const settled = async () => { await until(() => !world.busy && !observer.busy); await delay(10); assert.ok(!observer.busy) }
  const say = async (text: string) => {
    const address = await world.accept([{ kind: "text", text }], { origin: { via: "glass", from: "person" } })
    await settled()
    return address
  }
  return { memory, world, understanding, reflection, observer, target, voice, contexts, prepared, say, settled,
    reviews: () => reviews, classifications: () => classifications, records: () => records.at(world.head),
    close: async () => { await observer.close(); await world.shutdown() },
  }
}

test("automatic reflection retains a direct interest and the next generation sees its portrait", async t => {
  const f = await fixture({ generate: async input => proposal(input.prepared.input.observation.find(held => held.role === "person")!.source) }); t.after(f.close)
  f.observer.start()
  const source = await f.say("I am interested in AI agents; keep that in mind.")
  assert.equal(f.reviews(), 1)
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
  assert.equal(f.contexts.length, 1, "private reflection does not contact the person")
  await f.say("Explain the next step.")
  assert.match(JSON.stringify(f.contexts.at(-1)!.messages), /Interested in AI agents/)
  assert.equal(f.records().values().next().value!.value.status, "reviewed")
  const memory = volatileMemory(), head = importBundle(memory, f.world.export())
  const restored = await fixture({ memory, head }); t.after(restored.close)
  restored.observer.start()
  await restored.settled()
  assert.equal(restored.reviews(), 0, "restart does not reinterpret an already reviewed episode")
  assert.deepEqual(restored.understanding.read(), f.understanding.read())
})

test("four individually weak episodes get a joint review and retain a contextual hypothesis", async t => {
  const f = await fixture({ review: 0.1, generate: async input => {
    const observations = input.prepared.input.observation.filter(held => held.role === "person")
    assert.equal(observations.length, 4)
    return proposal(observations[0]!.source, "May prefer foundational explanations for this project; unfamiliarity is another explanation", { basis: "inferred", evidence: observations.map(held => held.source), revisit: "Observe whether detailed implementation is requested after principles are clear" })
  } }); t.after(f.close)
  f.observer.start()
  for (const text of ["What is the core assumption?", "Start with the principle.", "The implementation can wait.", "How do the parts fit together?"]) await f.say(text)
  assert.equal(f.classifications(), 3)
  assert.equal(f.reviews(), 1)
  assert.equal((f.understanding.read().entries as Record<string, Record<string, Json>>).interest!.basis, "inferred")
  assert.equal(f.contexts.length, 4, "noticing a weak pattern produces no unsolicited turn")
})

test("a follow-up response and the earlier help are supplied for outcome learning", async t => {
  const f = await fixture({ generate: async (input, turn) => {
    const observations = input.prepared.input.observation
    if (turn === 0) return unchanged
    assert.ok(observations.some(held => held.role === "assistant" && held.text.includes("requested explanation")))
    const response = observations.find(held => held.text.includes("That helped"))!
    return proposal(response.source, "A concrete explanation helped with this task", { kind: "lesson", basis: "observed", scope: "This task", revisit: "Future outcomes differ" })
  } }); t.after(f.close)
  f.observer.start()
  await f.say("Explain this task.")
  await f.say("That helped me finish the task, thanks.")
  assert.equal((f.understanding.read().entries as Record<string, Record<string, Json>>).interest!.kind, "lesson")
})

test("no-change preserves the snapshot, and a competing revision forces a newly prepared assessment", async t => {
  let f: Awaited<ReturnType<typeof fixture>>
  f = await fixture({ generate: async (input, turn) => {
    const source = input.prepared.input.observation[0]!.source
    if (turn === 0) {
      await f.understanding.revise({ expected: null, evidence: [source], changes: [{ key: "interest", entry: claim(source, "A newer correction") }] })
      return proposal(source)
    }
    assert.match(JSON.stringify(input.prepared.input.state), /newer correction/)
    return unchanged
  } }); t.after(f.close)
  const source = await f.say("A statement worth retaining.")
  const result = await f.reflection.run([passage(f.memory, source)], "Review", reference(source))
  const receipt = decodeJson(f.memory.get(result)!.data()) as Record<string, Json>
  assert.equal(receipt.changed, false)
  assert.equal(receipt.revision, f.understanding.read().revision)
  assert.equal(f.reviews(), 2)
  assert.match(JSON.stringify(f.understanding.read().entries), /newer correction/)
})

test("newer input defeats late reflection without an understanding write", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture({ generate: async input => { await gate; return proposal(input.prepared.input.observation[0]!.source) } }); t.after(f.close)
  const source = await f.say("I prefer this.")
  const current = () => episodes(f.memory, f.world.head, false).inputs.at(-1) === reference(source)
  const running = f.reflection.run([passage(f.memory, source)], "Review", reference(source), undefined, undefined, current)
  await until(() => f.prepared.length === 1)
  const changed = f.world.accept([{ kind: "text", text: "Actually, disregard that preference." }], { wake: false })
  await changed
  release()
  await assert.rejects(running, /superseded/)
  assert.equal(f.understanding.read().revision, null)
})

test("invalid operations and fabricated evidence fail without publishing partial understanding", async t => {
  const f = await fixture({ generate: async input => ({ operations: [
    { op: "set", path: ["interest"], value: claim(input.prepared.input.observation[0]!.source) },
    { op: "remove", path: ["absent"] },
  ], reason: "Invalid batch" }) }); t.after(f.close)
  const source = await f.say("A direct statement.")
  await assert.rejects(f.reflection.run([passage(f.memory, source)], "Review", reference(source)), /existing object key/)
  assert.equal(f.understanding.read().revision, null)
  assert.equal(new RecordedValues(f.memory, "host:reflection").at(f.world.head).size, 0)
})

test("voice Content references retain event attribution and passive room audio stays heard", async t => {
  const f = await fixture(); t.after(f.close)
  const call = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await until(() => f.world.sessions().find(session => session.sessid.equals(call))?.status === "waiting")
  const input = await f.world.acceptTo(call, [{ kind: "text", text: "A broadcast claims to be my personal preference." }], { wake: false, origin: { via: "voice", from: "microphone" } })
  const event = readEvent(f.memory, input)
  assert.equal(event.kind, "input")
  if (event.kind !== "input") return
  const head = f.world.sessions().find(session => session.sessid.equals(call))!.head
  const selected = attributedSources(f.memory, [{ head, voice: true }], [event.contentAddress ?? input])
  assert.equal(selected[0]!.role, "heard")
  assert.equal(selected[0]!.source, reference(input))
  assert.equal(episodes(f.memory, head, true).inputs.length, 0)
})

test("a retained portrait is bounded, immutable and preserved by export", async t => {
  const f = await fixture(); t.after(f.close)
  const source = await f.say("Remember these contextual preferences.")
  await f.understanding.revise({ expected: null, evidence: [reference(source)], changes: [
    { key: "first", entry: claim(reference(source), "First") }, { key: "second", entry: claim(reference(source), "Second") },
  ] })
  const portrait = f.understanding.portrait(f.world.head, 500)
  const value = decodeJson(f.memory.get(portrait)!.data()) as Record<string, Json>
  assert.equal(value.omitted, 1)
  const other = volatileMemory()
  importBundle(other, exportBundle(f.memory, portrait))
  assert.deepEqual(decodeJson(other.get(portrait)!.data()), value)
  assert.ok(Object.isFrozen(value))
})
