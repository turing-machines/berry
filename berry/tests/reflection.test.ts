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
import { canonicalized, parseReference, reference } from "../processor/references.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { classifierFrame, type ClassifierAnswers, type Context } from "../model.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { decodeJson, type Json } from "../utils/json.ts"
import { argumentOf } from "../composition/execution.ts"
import { sessionEnd } from "../processor/session-view.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"

type Packet = { expected: string | null; feedback: Json; prepared: { input: { state: Record<string, Json>; observation: { source: string; role: string; text: string }[] } } }
const packet = (context: Context) => parseJson(canonicalized(context.addresses, context.argument!.text), { repair: false }) as Packet
const claim = (source: string, text = "Interested in AI agents", extra: Record<string, Json> = {}): Json => ({ kind: "belief", claim: text, scope: "Technical conversations", basis: "stated", status: "active", evidence: [source], counterevidence: [], revisit: "The person changes this preference", ...extra })
const proposal = (source: string, text?: string, extra?: Record<string, Json>) => ({ operations: [{ op: "set", path: ["interest"], value: claim(source, text, extra) }], reason: "The observations warrant updating this contextual claim." })
const unchanged = { operations: [], reason: "The observations do not change the current understanding." }
const assessed = (scores: Partial<Record<"unsupported" | "lost" | "unassessed", number>> = {}): ClassifierAnswers =>
  Object.fromEntries(Object.entries({ unsupported: 0.1, lost: 0.1, unassessed: 0.1, ...scores }).map(([key, noul]) => [key, { type: "noul", noul }]))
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
  retryMs?: number
  voiceReply?: boolean
  assess?: (state: Json, turn: number) => Promise<ClassifierAnswers>
} = {}) {
  const memory = options.memory ?? volatileMemory(), heads = new VolatileHead()
  if (options.head !== undefined) await heads.compareExchange(undefined, options.head)
  let world!: World
  const understanding = new Understanding(memory, () => world, { entries: 256, valueBytes: 65536 })
  const reflection = new Reflection(memory, () => world, understanding, () => target, options.timeoutMs ?? 2000, () => options.assess === undefined ? undefined : assessmentTarget, 1000)
  const source = withReturns(readSource(new URL("../seed", import.meta.url).pathname), "reflection-update", responseSchema)
  const offered = seedOffer(source, [understanding, reflection])
  const target = importBundle(memory, compileSeed(source, "reflection-update", offered))
  const signal = importBundle(memory, compileSeed(source, "reflection-signal", offered))
  const assessmentTarget = importBundle(memory, compileSeed(source, "reflection-assessment", offered))
  const voice = importBundle(memory, compileSeed(source, "voice", offered))
  const chat = compileSeed(source, "chat", offered)
  let reviews = 0, classifications = 0, assessments = 0
  const contexts: Context[] = [], prepared: Packet[] = []
  const machine = new Machine({ memory, heads, resultBytes: 64 * 1024, tools: [understanding, reflection],
    background: address => ["chat", "voice"].includes(readContextDescriptor(memory, address).name) ? understanding.portrait() : undefined,
    own: address => address.equals(target) || address.equals(signal) || address.equals(assessmentTarget),
    model: address => {
      if (address.equals(assessmentTarget)) return classifierFrame({ classify: async state => ({ answers: await options.assess!(state, assessments++) }) }, readContextDescriptor(memory, assessmentTarget).questions!)
      if (address.equals(signal)) return classifierFrame({ classify: async () => {
        classifications++
        return { answers: { review: { type: "noul", noul: options.review ?? 0.9 } } }
      } }, readContextDescriptor(memory, signal).questions!)
      return { generate: async context => {
        if (address.equals(target)) {
          const input = packet(context)
          prepared.push(input)
          const turn = reviews++
          return ScriptedModel.say(JSON.stringify(await options.generate?.(input, turn) ?? unchanged))
        }
        contexts.push(context)
        return address.equals(voice) ? { items: options.voiceReply ? [{ kind: "text" as const, text: "Here is the explanation." }] : [], finishReason: "yield" as const } : ScriptedModel.say("Here is the requested explanation.")
      } }
    },
  })
  if (options.head !== undefined) await machine.start()
  else await machine.start(chat, appendValue(memory, {}))
  world = new World(machine, { maxSteps: 80 })
  const observer = new ReflectionObserver(memory, () => world, reflection, address => {
    const name = readContextDescriptor(memory, address).name
    return name === "chat" || name === "voice" ? name : undefined
  }, signal, undefined, 4, 1000, options.retryMs ?? 5)
  const records = new RecordedValues(memory, "host:reflection-observer")
  const settled = async () => { await until(() => !world.busy && !observer.busy); await delay(10); assert.ok(!observer.busy) }
  const say = async (text: string) => {
    const address = await world.accept([{ kind: "text", text }], { origin: { via: "glass", from: "person" } })
    await settled()
    return address
  }
  return { memory, world, understanding, reflection, observer, target, voice, contexts, prepared, say, settled,
    reviews: () => reviews, classifications: () => classifications, assessments: () => assessments, records: () => records.at(world.head),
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

test("weak signals accumulate across chat and voice rather than restarting the cadence per session", async t => {
  const f = await fixture({ review: 0.1, voiceReply: true, generate: async input => {
    const people = input.prepared.input.observation.filter(held => held.role === "person")
    assert.equal(people.length, 4)
    return proposal(people[0]!.source, "May prefer foundational explanations across these conversations", { basis: "inferred", evidence: people.map(held => held.source) })
  } }); t.after(f.close)
  f.observer.start()
  await f.say("Start from the principle.")
  await f.say("Implementation can wait.")
  const call = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await until(() => f.world.sessions({ ended: true }).find(session => session.sessid.equals(call))?.status === "waiting")
  for (const text of ["How do the parts fit together?", "What assumption does that depend on?"]) {
    const input = await f.world.acceptTo(call, [{ kind: "text", text }], { origin: { via: "voice", from: "person" } })
    await until(() => {
      const record = f.records().get("reflection")?.value
      return record?.latest === reference(input) && !f.observer.busy
    })
  }
  assert.equal(f.reviews(), 1)
  assert.equal(f.classifications(), 3)
  assert.equal((f.understanding.read().entries as Record<string, Record<string, Json>>).interest!.basis, "inferred")
})

test("switching conversations during reflection does not lose the unreviewed episode", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture({ generate: async input => { await gate; return proposal(input.prepared.input.observation.find(held => held.role === "person")!.source) } }); t.after(f.close)
  f.observer.start()
  const input = await f.world.accept([{ kind: "text", text: "I am interested in AI agents." }])
  await until(() => f.prepared.length === 1)
  await f.world.launch(f.voice, appendValue(f.memory, {}))
  release()
  await until(() => f.records().get("reflection")?.value.status === "reviewed" && !f.observer.busy)
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(input)) })
})

test("a slow background review does not block chat or voice and finishes before reviewing subsequent input", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const f = await fixture({ generate: async (input, turn) => {
    if (turn === 0) { await gate; return proposal(input.prepared.input.observation.find(held => held.role === "person")!.source) }
    assert.match(JSON.stringify(input.prepared.input.state), /Interested in AI agents/)
    const correction = input.prepared.input.observation.find(held => held.text.includes("Only discuss"))!
    return proposal(correction.source, "Only discuss AI agents when asked")
  } }); t.after(f.close)
  f.observer.start()
  const first = await f.world.accept([{ kind: "text", text: "I am interested in AI agents." }])
  await until(() => f.prepared.length === 1)
  const second = await f.world.accept([{ kind: "text", text: "Only discuss that topic when I ask." }])
  await until(() => f.contexts.length === 2 && f.world.status === "terminal")
  const voice = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await until(() => f.world.sessions({ ended: true }).find(session => session.sessid.equals(voice))?.status === "waiting")
  assert.equal(f.observer.busy, true)
  assert.equal(f.prepared.length, 1, "new conversation input must not cancel and restart the held review")
  assert.equal(f.understanding.read().revision, null)
  release()
  await until(() => f.records().get("reflection")?.value.latest === reference(second) && !f.observer.busy)
  assert.equal(f.reviews(), 2)
  assert.equal(f.prepared[0]!.prepared.input.observation.some(held => held.source === reference(first)), true)
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(second), "Only discuss AI agents when asked") })
})

test("a background timeout retries the unacknowledged evidence without waiting for another message", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const f = await fixture({ timeoutMs: 40, generate: async (input, turn) => {
    if (turn === 0) await gate
    return proposal(input.prepared.input.observation.find(held => held.role === "person")!.source)
  } }); t.after(f.close)
  f.observer.start()
  const source = await f.world.accept([{ kind: "text", text: "Keep this preference." }])
  await until(() => f.records().get("reflection")?.value.status === "reviewed" && !f.observer.busy)
  assert.equal(f.reviews(), 2, "a cancelled generation must not be reused as a successful execution")
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
  release()
})

test("a long background review drains every intervening input across bounded batches", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const f = await fixture({ timeoutMs: 5000, generate: async (_input, turn) => {
    if (turn === 0) await gate
    return unchanged
  } }); t.after(f.close)
  f.observer.start()
  const sources = [await f.world.accept([{ kind: "text", text: "First observation." }])]
  await until(() => f.prepared.length === 1)
  for (let n = 0; n < 20; n++) {
    sources.push(await f.world.accept([{ kind: "text", text: `Observation ${n + 2}.` }]))
    await until(() => f.world.status === "terminal")
  }
  assert.equal(f.reviews(), 1, "input continues while the initial background generation is held")
  release()
  await f.settled()
  const reviewed = new Set(f.prepared.flatMap(input => input.prepared.input.observation.filter(held => held.role === "person").map(held => held.source)))
  assert.deepEqual(reviewed, new Set(sources.map(reference)), "no intervening evidence falls out of the recent window")
  assert.ok(f.prepared.every(input => input.prepared.input.observation.length <= 16))
  assert.equal(f.records().get("reflection")!.value.latest, reference(sources.at(-1)!))
  assert.equal(f.contexts.length, sources.length, "background catch-up does not create unsolicited replies")
})

test("an exhausted batch waits for new input, even across a restart", async t => {
  const first = await fixture({ generate: async () => { throw new Error("Provider unavailable") } }); t.after(first.close)
  first.observer.start()
  const source = await first.say("Keep this preference.")
  const record = first.records().get("reflection")!.value
  assert.equal(record.status, "failed")
  assert.deepEqual(record.cursors, {})
  assert.equal(record.batch, null)
  assert.deepEqual(record.exhausted, { [reference(first.world.sessions({ ended: true })[0]!.sessid)]: reference(source) })
  assert.equal(record.pending, 0, "retrying does not repeatedly count the same unread episode")
  assert.equal(first.reviews(), 3, "a failed execution is no candidate: three attempts, no reconsideration of a provider fault")
  const memory = volatileMemory(), head = importBundle(memory, first.world.export())
  const restored = await fixture({ memory, head, generate: async input => proposal(input.prepared.input.observation.find(held => held.role === "person")!.source) }); t.after(restored.close)
  restored.observer.start()
  await restored.settled()
  assert.equal(restored.reviews(), 0, "an activation grants a poisoned batch no new round")
  await restored.say("Another note.")
  assert.equal(restored.reviews(), 1)
  assert.ok(restored.prepared[0]!.prepared.input.observation.some(held => held.source === reference(source)), "unacknowledged evidence joins the next batch")
  assert.deepEqual(restored.understanding.read().entries, { interest: claim(reference(source)) })
  assert.deepEqual(restored.records().get("reflection")!.value.exhausted, {})
})

test("a restart during a review resumes its recorded batch and the standing execution", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const first = await fixture({ generate: async () => { await gate; return unchanged } })
  first.observer.start()
  const source = await first.world.accept([{ kind: "text", text: "I am interested in AI agents." }])
  await until(() => first.prepared.length === 1)
  // A later reply moves every recomputed window; the recorded batch stays whole.
  await first.world.accept([{ kind: "text", text: "Also mention the budget." }])
  await until(() => first.world.status === "terminal")
  assert.equal(first.records().get("reflection")!.value.status, "running")
  const memory = volatileMemory(), head = importBundle(memory, first.world.export())
  const restored = await fixture({ memory, head, generate: async input => proposal(input.prepared.input.observation.find(held => held.role === "person")!.source) }); t.after(restored.close)
  // As the runtime does on a restored record: standing sessions continue.
  void restored.world.resumeSessions()
  restored.observer.start()
  await until(() => restored.records().get("reflection")?.value.status === "reviewed" && !restored.observer.busy)
  const updates = restored.world.sessions({ ended: true }).filter(session => argumentOf(restored.memory, session.sessid).prepared !== undefined)
  assert.equal(updates.length, 2, "one execution per reviewed batch; none launched beside the standing one")
  assert.deepEqual(restored.prepared[0]!.prepared.input.observation.filter(held => held.role === "person").map(held => held.source), [reference(source)])
  assert.deepEqual(restored.understanding.read().entries, { interest: claim(reference(source)) })
  await restored.settled()
  assert.equal(restored.reviews(), 2, "the later input is reviewed in its own batch")
  release()
  await first.close()
})

test("a failed batch keeps its remaining attempts across a restart", async t => {
  const first = await fixture({ retryMs: 60_000, generate: async () => { throw new Error("Provider unavailable") } }); t.after(first.close)
  first.observer.start()
  const source = await first.world.accept([{ kind: "text", text: "Keep this preference." }])
  await until(() => first.records().get("reflection")?.value.status === "failed")
  const batch = first.records().get("reflection")!.value.batch as Record<string, Json>
  assert.equal(batch.attempts, 1)
  const memory = volatileMemory(), head = importBundle(memory, first.world.export())
  const restored = await fixture({ memory, head, generate: async input => proposal(input.prepared.input.observation.find(held => held.role === "person")!.source) }); t.after(restored.close)
  restored.observer.start()
  await until(() => restored.records().get("reflection")?.value.status === "reviewed" && !restored.observer.busy)
  assert.equal(restored.classifications(), 0, "a classified batch is not classified again")
  assert.equal(restored.reviews(), 1)
  const returned = restored.world.sessions({ ended: true }).filter(session => argumentOf(restored.memory, session.sessid).prepared !== undefined && (() => { const end = sessionEnd(restored.memory, session.head); return end !== undefined && "returned" in end })())
  assert.deepEqual(returned.map(session => JSON.parse(argumentOf(restored.memory, session.sessid).id as string).attempt), [1], "the retry continues the recorded attempt count")
  assert.deepEqual(restored.understanding.read().entries, { interest: claim(reference(source)) })
})

test("one reflection identity keeps one live execution; other input supersedes the standing one", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const f = await fixture({ generate: async (input, turn) => {
    if (turn === 0) await gate
    return proposal(input.prepared.input.observation[0]!.source)
  } }); t.after(f.close)
  const source = await f.say("A direct statement.")
  const other = await f.say("Another statement.")
  const id = reference(source)
  void f.reflection.run([passage(f.memory, other)], "Review", id).catch(() => undefined)
  await until(() => f.prepared.length === 1)
  const stale = f.world.sessions({ ended: true }).find(session => argumentOf(f.memory, session.sessid).prepared !== undefined)!.sessid
  await f.reflection.run([passage(f.memory, source)], "Review", id)
  // A scripted provider ignores abort; the cut lands when its step returns.
  release()
  await until(() => f.world.sessions({ ended: true }).find(session => session.sessid.equals(stale))!.status === "terminal")
  const end = f.world.sessions({ ended: true }).find(session => session.sessid.equals(stale))!
  assert.ok(sessionEnd(f.memory, end.head) !== undefined && "cancelled" in sessionEnd(f.memory, end.head)!, "the superseded execution is interrupted, not left to generate unread")
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
})

test("passive audio before the first person input cannot strand the background cursor", async t => {
  const f = await fixture({ voiceReply: true }); t.after(f.close)
  f.observer.start()
  const call = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await until(() => f.world.sessions({ ended: true }).find(session => session.sessid.equals(call))?.status === "waiting")
  for (let n = 0; n < 20; n++) await f.world.acceptTo(call, [{ kind: "text", text: `Room audio ${n}.` }], { wake: false })
  assert.equal(f.reviews(), 0)
  const source = await f.world.acceptTo(call, [{ kind: "text", text: "Keep explanations concrete for this project." }])
  await until(() => f.records().get("reflection")?.value.latest === reference(source) && !f.observer.busy)
  assert.equal(f.reviews(), 1)
  assert.ok(f.prepared[0]!.prepared.input.observation.some(held => held.source === reference(source) && held.role === "person"))
  assert.ok(f.prepared[0]!.prepared.input.observation.length <= 16)
})

test("deferred weak episodes survive restart and contribute to the joint review", async t => {
  const first = await fixture({ review: 0.1 }); t.after(first.close)
  first.observer.start()
  await first.say("Begin with the principle.")
  await first.say("Implementation can wait.")
  const memory = volatileMemory(), head = importBundle(memory, first.world.export())
  const restored = await fixture({ memory, head, review: 0.1, generate: async input => {
    const people = input.prepared.input.observation.filter(held => held.role === "person")
    assert.equal(people.length, 4)
    return proposal(people[0]!.source, "May prefer foundations in this project", { basis: "inferred", evidence: people.map(held => held.source) })
  } }); t.after(restored.close)
  restored.observer.start()
  await restored.say("What is the central assumption?")
  assert.equal(restored.reviews(), 0)
  await restored.say("How do the parts fit?")
  assert.equal(restored.reviews(), 1)
  assert.equal(restored.records().get("reflection")?.value.pending, 0)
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
  await assert.rejects(running, /superseded/)
  release()
  assert.equal(f.understanding.read().revision, null)
})

test("a timed-out assessment is interrupted and its late answer cannot publish", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture({ timeoutMs: 30, generate: async input => { await gate; return proposal(input.prepared.input.observation[0]!.source) } }); t.after(f.close)
  const source = await f.say("A direct statement.")
  await assert.rejects(f.reflection.run([passage(f.memory, source)], "Review", reference(source)), /did not end within/)
  release()
  await f.settled()
  assert.equal(f.understanding.read().revision, null)
  assert.equal(new RecordedValues(f.memory, "host:reflection").at(f.world.head).size, 0)
})

test("invalid operations fail without publishing partial understanding", async t => {
  const f = await fixture({ generate: async input => ({ operations: [
    { op: "set", path: ["interest"], value: claim(input.prepared.input.observation[0]!.source) },
    { op: "remove", path: ["absent"] },
  ], reason: "Invalid batch" }) }); t.after(f.close)
  const source = await f.say("A direct statement.")
  await assert.rejects(f.reflection.run([passage(f.memory, source)], "Review", reference(source)), /existing object key/)
  assert.equal(f.understanding.read().revision, null)
  assert.equal(new RecordedValues(f.memory, "host:reflection").at(f.world.head).size, 0)
})

test("standing data outside the prepared sources cannot become evidence", async t => {
  const f = await fixture({ generate: async input => proposal(input.expected!) }); t.after(f.close)
  const source = await f.say("A direct statement.")
  await f.understanding.revise({ expected: null, evidence: [reference(source)], changes: [{ key: "interest", entry: claim(reference(source)) }] })
  const before = f.understanding.read()
  await assert.rejects(f.reflection.run([passage(f.memory, source)], "Review", reference(source)), /outside its prepared sources/)
  assert.deepEqual(f.understanding.read(), before)
  assert.equal(new RecordedValues(f.memory, "host:reflection").at(f.world.head).size, 0)
})

test("semantic assessment requests repair before a boundary can erase an independent interest", async t => {
  const f = await fixture({
    assess: async (state, turn) => {
      assert.match(JSON.stringify(state), /Interested in AI agents/)
      assert.match(JSON.stringify(state), /unsolicited/)
      return assessed({ lost: turn === 0 ? 0.62 : 0.1 })
    },
    generate: async (input, turn) => {
      const entry = claim(input.prepared.input.observation[0]!.source, "Avoid unsolicited AI-agent recommendations", { scope: "Unsolicited recommendations" })
      if (turn === 1) {
        assert.match(JSON.stringify(input.feedback), /lost: Preserve independent prior information/)
        assert.deepEqual(f.understanding.read().entries, input.prepared.input.state, "the rejected candidate never replaced the snapshot")
      }
      return { operations: [{ op: "set", path: [turn === 0 ? "interest" : "recommendations"], value: entry }], reason: "Apply the recommendation boundary." }
    },
  }); t.after(f.close)
  const original = await f.say("I am interested in AI agents.")
  await f.understanding.revise({ expected: null, evidence: [reference(original)], changes: [{ key: "interest", entry: claim(reference(original)) }] })
  const correction = await f.say("Please stop unsolicited AI-agent recommendations.")
  const result = await f.reflection.run([passage(f.memory, correction)], "Review", reference(correction))
  assert.equal(f.reviews(), 2)
  assert.equal(f.assessments(), 2)
  assert.deepEqual((f.understanding.read().entries as Record<string, Json>).interest, claim(reference(original)))
  assert.ok((f.understanding.read().entries as Record<string, Json>).recommendations)
  const receipt = decodeJson(f.memory.get(result)!.data()) as Record<string, Json>
  assert.equal(typeof receipt.assessment, "string", "the accepted assessment remains addressed in the receipt")
  const restored = volatileMemory()
  importBundle(restored, exportBundle(f.memory, result))
  assert.deepEqual(decodeJson(restored.get(result)!.data()), receipt)
  const assessment = readEvent(restored, parseReference(receipt.assessment, "assessment"))
  assert.equal(assessment.kind, "return", "the receipt retains the actual assessment, not only its launch argument")
  if (assessment.kind === "return") {
    const words = decodeContent(restored.get(assessment.value)!).filter(part => part.kind === "text").map(part => part.text).join("")
    assert.equal(JSON.parse(words).lost.noul, 0.1)
  }
  assert.equal(readEvent(restored, parseReference(receipt.trace, "trace")).kind, "return")
})

test("a no-change placeholder is reconsidered rather than reported as successful remembering", async t => {
  const f = await fixture({
    assess: async (_state, turn) => assessed({ unassessed: turn === 0 ? 0.95 : 0.1 }),
    generate: async (input, turn) => {
      if (turn === 0) return { operations: [], reason: "Loading the supplied argument before deciding." }
      assert.match(JSON.stringify(input.feedback), /unassessed: Actually assess/)
      assert.equal(f.understanding.read().revision, null)
      return proposal(input.prepared.input.observation[0]!.source)
    },
  }); t.after(f.close)
  const source = await f.say("I am interested in AI agents. Keep that in mind.")
  await f.reflection.run([passage(f.memory, source)], "Review", reference(source))
  assert.equal(f.reviews(), 2)
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
})

test("repeatedly unsupported assertions fail after one reconsideration without a write", async t => {
  const f = await fixture({
    assess: async () => assessed({ unsupported: 0.65 }),
    generate: async input => proposal(input.prepared.input.observation[0]!.source, "Always prefers foundational explanations"),
  }); t.after(f.close)
  const source = await f.say("What is the central assumption here?")
  await assert.rejects(f.reflection.run([passage(f.memory, source)], "Review", reference(source)), /unsupported: Keep new claims/)
  assert.equal(f.reviews(), 2)
  assert.equal(f.assessments(), 2)
  assert.equal(f.understanding.read().revision, null)
  assert.equal(new RecordedValues(f.memory, "host:reflection").at(f.world.head).size, 0)
})

test("a real no-change assessment is retained without creating an understanding snapshot", async t => {
  const f = await fixture({ assess: async () => assessed({ unsupported: 0.64, lost: 0.49, unassessed: 0.49 }) }); t.after(f.close)
  const source = await f.say("Hello.")
  const result = await f.reflection.run([passage(f.memory, source)], "Review", reference(source))
  const receipt = decodeJson(f.memory.get(result)!.data()) as Record<string, Json>
  assert.equal(receipt.status, "unchanged")
  assert.equal(receipt.revision, null)
  assert.equal(typeof receipt.assessment, "string")
  assert.equal(f.assessments(), 1)
})

test("an unavailable assessment cannot silently admit the candidate", async t => {
  const f = await fixture({ assess: async () => { throw new Error("Assessment unavailable") }, generate: async input => proposal(input.prepared.input.observation[0]!.source) }); t.after(f.close)
  const source = await f.say("I am interested in AI agents.")
  await assert.rejects(f.reflection.run([passage(f.memory, source)], "Review", reference(source)), /reflection execution failed: Assessment unavailable/)
  assert.equal(f.reviews(), 1)
  assert.equal(f.understanding.read().revision, null)
})

test("generation, assessment and admission use the same detached source passages", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture({
    generate: async input => { await gate; return proposal(input.prepared.input.observation[0]!.source) },
    assess: async state => { assert.match(JSON.stringify(state), /original statement/); assert.doesNotMatch(JSON.stringify(state), /mutated evidence/); return assessed() },
  }); t.after(f.close)
  const source = await f.say("An original statement about AI agents.")
  const passages = [{ ...passage(f.memory, source) }]
  const running = f.reflection.run(passages, "Review", reference(source))
  await until(() => f.prepared.length === 1)
  passages[0]!.text = "mutated evidence"
  passages[0]!.source = reference(appendValue(f.memory, "unrelated document"))
  release()
  const receipt = decodeJson(f.memory.get(await running)!.data()) as Record<string, Json>
  assert.deepEqual(receipt.evidence, [reference(source)])
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
})

test("newer conversation evidence cancels a pending semantic assessment before its provider returns", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await fixture({ assess: async () => { await gate; return assessed() }, generate: async input => proposal(input.prepared.input.observation[0]!.source) }); t.after(f.close)
  const source = await f.say("I am interested in AI agents.")
  const current = () => episodes(f.memory, f.world.head, false).inputs.at(-1) === reference(source)
  const running = f.reflection.run([passage(f.memory, source)], "Review", reference(source), undefined, undefined, current)
  await until(() => f.assessments() === 1)
  await f.world.accept([{ kind: "text", text: "Actually, disregard that." }], { wake: false })
  await assert.rejects(running, /superseded/)
  release()
  assert.equal(f.understanding.read().revision, null)
})

test("topic names matching Object properties remain ordinary entry keys", async t => {
  const f = await fixture({ generate: async input => ({ operations: [{ op: "set", path: ["constructor"], value: claim(input.prepared.input.observation[0]!.source) }], reason: "The topic has evidence." }) }); t.after(f.close)
  const source = await f.say("A statement about constructors.")
  await f.reflection.run([passage(f.memory, source)], "Review", reference(source))
  assert.deepEqual((f.understanding.read().entries as Record<string, Json>)["constructor"], claim(reference(source)))
})

test("writer admission retains the assessed data despite caller mutation", async t => {
  const f = await fixture(); t.after(f.close)
  const source = await f.say("A direct statement.")
  const entries = { interest: claim(reference(source)) as Record<string, Json> }
  const report = { reason: "The observed statement warrants this claim." }
  const pending = f.understanding.finish(null, entries, [reference(source)], report)
  entries.interest.claim = "A different unvalidated claim"
  report.reason = "A different reason"
  const receipt = decodeJson(f.memory.get(await pending)!.data()) as Record<string, Json>
  assert.equal(receipt.reason, "The observed statement warrants this claim.")
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
})

test("voice Content references retain event attribution and passive room audio stays heard", async t => {
  const f = await fixture(); t.after(f.close)
  const call = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await until(() => f.world.sessions({ ended: true }).find(session => session.sessid.equals(call))?.status === "waiting")
  const input = await f.world.acceptTo(call, [{ kind: "text", text: "A broadcast claims to be my personal preference." }], { wake: false, origin: { via: "voice", from: "microphone" } })
  const event = readEvent(f.memory, input)
  assert.equal(event.kind, "input")
  if (event.kind !== "input") return
  const head = f.world.sessions({ ended: true }).find(session => session.sessid.equals(call))!.head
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
