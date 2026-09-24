import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { Understanding, understandingSchema } from "../world/understanding.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import { Reflection } from "../composition/reflection.ts"
import { REFLECTION_POLICY, ReflectionObserver, type ReflectionPolicy } from "../composition/reflection-observer.ts"
import { Episodes } from "../composition/episodes.ts"
import { Recordings } from "../world/recordings.ts"
import { attributedSources, episodes, passage } from "../composition/reflection-evidence.ts"
import { compileSeed, seedOffer, withReturns } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { render, responseSchema } from "../llmjson/index.ts"
import { spokenGauge } from "../processor/gauge.ts"
import { VolatileStorage, volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { appendValue } from "../processor/invocation.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { canonicalized, parseReference, reference } from "../processor/references.ts"
import { appendContent, decodeContent, readEvent } from "../processor/record.ts"
import { classifierFrame, type ClassifierAnswers, type Context } from "../model.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { decodeJson, type Json } from "../utils/json.ts"
import { argumentOf } from "../composition/execution.ts"
import { sessionEnd } from "../processor/session-view.ts"
import type { Address } from "../memory/address.ts"
import { Memory } from "../memory/memory.ts"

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
const QUIET = 250
async function fixture(options: {
  generate?: (input: Packet, turn: number, context: Context) => Promise<Json>
  /** The episode score: fixed, or read from the episode's words. */
  review?: number | ((words: string) => number)
  memory?: Memory
  head?: Address
  timeoutMs?: number
  retryMs?: number
  voiceReply?: boolean
  assess?: (state: Json, turn: number) => Promise<ClassifierAnswers>
  policy?: Partial<ReflectionPolicy>
  quietMs?: number
  reviewTokens?: number
} = {}) {
  const memory = options.memory ?? volatileMemory(), heads = new VolatileHead()
  if (options.head !== undefined) await heads.compareExchange(undefined, options.head)
  let world!: World
  const understanding = new Understanding(memory, () => world, { entries: 256, valueBytes: 65536 })
  const reflection = new Reflection(memory, () => world, understanding, () => target, options.timeoutMs ?? 2000, () => options.assess === undefined ? undefined : assessmentTarget, 1000, undefined,
    options.reviewTokens === undefined ? {} : { reviewTokens: options.reviewTokens })
  const source = withReturns(readSource(new URL("../seed", import.meta.url).pathname), "reflection-update", responseSchema)
  const offered = seedOffer(source, [understanding, reflection])
  const target = importBundle(memory, compileSeed(source, "reflection-update", offered))
  const signal = importBundle(memory, compileSeed(source, "reflection-signal", offered))
  const assessmentTarget = importBundle(memory, compileSeed(source, "reflection-assessment", offered))
  const voice = importBundle(memory, compileSeed(source, "voice", offered))
  const chat = compileSeed(source, "chat", offered)
  let reviews = 0, classifications = 0, assessments = 0
  const contexts: Context[] = [], prepared: Packet[] = []
  const machine = new Machine({ memory, heads, resultBytes: 64 * 1024, tools: [understanding, reflection], utcNow: () => new Date().toISOString(),
    background: address => ["chat", "voice"].includes(readContextDescriptor(memory, address).name) ? understanding.portrait() : undefined,
    own: address => address.equals(target) || address.equals(signal) || address.equals(assessmentTarget),
    model: address => {
      if (address.equals(assessmentTarget)) return classifierFrame({ classify: async state => ({ answers: await options.assess!(state, assessments++) }) }, readContextDescriptor(memory, assessmentTarget).questions!)
      if (address.equals(signal)) return classifierFrame({ classify: async state => {
        classifications++
        const score = typeof options.review === "function" ? options.review(JSON.stringify(state)) : options.review ?? 0.9
        return { answers: { review: { type: "noul", noul: score } } }
      } }, readContextDescriptor(memory, signal).questions!)
      return { generate: async context => {
        if (address.equals(target)) {
          const input = packet(context)
          prepared.push(input)
          const turn = reviews++
          return ScriptedModel.say(JSON.stringify(await options.generate?.(input, turn, context) ?? unchanged))
        }
        contexts.push(context)
        return address.equals(voice) ? { items: options.voiceReply ? [{ kind: "text" as const, text: "Here is the explanation." }] : [], finishReason: "yield" as const } : ScriptedModel.say("Here is the requested explanation.")
      } }
    },
  })
  if (options.head !== undefined) await machine.start()
  else await machine.start(chat, appendValue(memory, {}))
  world = new World(machine, { maxSteps: 80 })
  const policy: ReflectionPolicy = { ...REFLECTION_POLICY, ...options.policy }
  const quietMs = options.quietMs ?? QUIET
  const episodes = new Episodes(memory, () => world, address => {
    const name = readContextDescriptor(memory, address).name
    return name === "chat" || name === "voice" ? name : undefined
  }, { quietMs })
  const observer = new ReflectionObserver(memory, () => world, reflection, episodes, signal, { policy, timeoutMs: 1000, retryMs: options.retryMs ?? 5 })
  const recordings = new Recordings(memory, () => world, { entries: 16, valueBytes: 65536 })
  const records = new RecordedValues(memory, "host:reflection-observer")
  const settled = async () => { await until(() => !world.busy && !observer.busy); await delay(10); assert.ok(!observer.busy) }
  /** The person's words, answered; the episode stays open. */
  const say = async (text: string) => {
    const before = contexts.length
    const address = await world.accept([{ kind: "text", text }], { origin: { via: "glass", from: "person" } })
    await until(() => contexts.length > before && world.execution()?.status === "terminal")
    return address
  }
  /** Quiet long enough to close the episode on the machine's clock, and whatever that set off settled. */
  const quiet = async () => { await delay(quietMs + 200); await settled(); await delay(100); await settled() }
  const person = (input: Packet) => input.prepared.input.observation.filter(held => held.role === "person").map(held => held.source)
  return { memory, world, understanding, reflection, observer, recordings, target, voice, contexts, prepared, say, quiet, settled, person, policy,
    reviews: () => reviews, classifications: () => classifications, assessments: () => assessments, records: () => records.at(world.head),
    record: () => records.at(world.head).get("reflection")?.value,
    reviewed: () => records.at(world.head).get("reflection")?.value.reviewed as number,
    close: async () => { await observer.close(); await world.shutdown() },
  }
}
const first = (input: Packet) => input.prepared.input.observation.find(held => held.role === "person")!.source
/** A call answered and back to waiting for speech. */
const heard = async (f: Awaited<ReturnType<typeof fixture>>, call: Address) => {
  await delay(20)
  await until(() => f.world.sessions().some(session => session.sessid.equals(call) && session.status === "waiting" && !session.busy))
}
const ended = (f: Awaited<ReturnType<typeof fixture>>, call: Address) => f.world.complete(call, appendContent(f.memory, [{ kind: "text", text: "The call ended." }]))

test("nothing is reviewed while a conversation goes on; its quiet close reviews the episode once, and the next generation sees the portrait", async t => {
  const f = await fixture({ generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  const source = await f.say("I am interested in AI agents; keep that in mind.")
  await f.say("Tell me more.")
  await f.say("And the next part.")
  assert.equal(f.classifications(), 0, "no classification per turn")
  assert.equal(f.reviews(), 0, "no portrait is rewritten mid-conversation")
  await f.quiet()
  assert.equal(f.classifications(), 1, "one classification per closed episode")
  assert.equal(f.reviews(), 1)
  assert.deepEqual(f.prepared[0]!.prepared.input.observation.filter(held => held.role === "person").length, 3, "the whole episode is one review")
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
  assert.equal(f.contexts.length, 3, "private reflection does not contact the person")
  await f.say("Explain the next step.")
  assert.match(JSON.stringify(f.contexts.at(-1)!.messages), /Interested in AI agents/)
  assert.equal(f.record()!.status, "reviewed")
  const memory = volatileMemory(), head = importBundle(memory, f.world.export())
  const restored = await fixture({ memory, head }); t.after(restored.close)
  restored.observer.start()
  await restored.settled()
  assert.equal(restored.reviews(), 0, "restart does not reinterpret an already reviewed episode")
  assert.deepEqual(restored.understanding.read(), f.understanding.read())
})

test("weak episodes wait, then are reviewed together once their scores add up", async t => {
  const f = await fixture({ review: 0.5, generate: async input => {
    const people = f.person(input)
    assert.equal(people.length, 3)
    return proposal(people[0]!, "May prefer foundational explanations for this project; unfamiliarity is another explanation", { basis: "inferred", evidence: people, revisit: "Observe whether detailed implementation is requested after principles are clear" })
  } }); t.after(f.close)
  f.observer.start()
  for (const text of ["What is the core assumption?", "Start with the principle.", "The implementation can wait."]) {
    await f.say(text)
    await f.quiet()
  }
  assert.equal(f.classifications(), 3)
  assert.equal(f.reviews(), 1, "three weak episodes, one joint review")
  assert.equal((f.understanding.read().entries as Record<string, Record<string, Json>>).interest!.basis, "inferred")
  assert.deepEqual(f.record()!.pending, [])
})

test("a salient episode is reviewed at once, together with the weak ones waiting before it", async t => {
  const f = await fixture({ review: words => /decided/.test(words) ? 0.9 : 0.3, generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  const weak = await f.say("I sometimes read about agents.")
  await f.quiet()
  assert.equal(f.reviews(), 0)
  const salient = await f.say("I decided to build an agent product.")
  await f.quiet()
  assert.equal(f.reviews(), 1)
  assert.deepEqual(f.person(f.prepared[0]!), [reference(weak), reference(salient)], "the salient episode captures the weak one")
})

test("a weak episode nothing salient comes for expires unreviewed and costs no generation", async t => {
  const f = await fixture({ review: words => /decided/.test(words) ? 0.9 : 0.3, policy: { captureMs: 600 }, generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  const weak = await f.say("Just thinking aloud.")
  await f.quiet()
  await until(() => f.record()?.status === "expired" && !f.observer.busy)
  assert.equal(f.reviews(), 0)
  assert.deepEqual(f.record()!.pending, [], "the expired episode is acknowledged")
  assert.ok(f.reviewed() > 0)
  void weak
  const salient = await f.say("I decided to learn Rust.")
  await f.quiet()
  assert.deepEqual(f.person(f.prepared[0]!), [reference(salient)], "an expired episode is not reviewed later")
})

test("the daily bound holds reviews back until its window reopens", async t => {
  const f = await fixture({ policy: { daily: 1, windowMs: 1500 }, generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  await f.say("I am interested in AI agents.")
  await f.quiet()
  assert.equal(f.reviews(), 1)
  const second = await f.say("I also want to learn Rust.")
  await f.quiet()
  assert.equal(f.reviews(), 1, "the second salient episode waits: the window allows one review")
  assert.equal(f.record()!.status, "capped")
  await until(() => f.reviews() === 2 && !f.observer.busy)
  assert.deepEqual(f.person(f.prepared[1]!), [reference(second)])
})

test("a follow-up response and the earlier help are supplied for outcome learning", async t => {
  const f = await fixture({ generate: async input => {
    const observations = input.prepared.input.observation
    assert.ok(observations.some(held => held.role === "assistant" && held.text.includes("requested explanation")))
    const response = observations.find(held => held.text.includes("That helped"))!
    return proposal(response.source, "A concrete explanation helped with this task", { kind: "lesson", basis: "observed", scope: "This task", revisit: "Future outcomes differ" })
  } }); t.after(f.close)
  f.observer.start()
  await f.say("Explain this task.")
  await f.say("That helped me finish the task, thanks.")
  await f.quiet()
  assert.equal(f.reviews(), 1)
  assert.equal((f.understanding.read().entries as Record<string, Record<string, Json>>).interest!.kind, "lesson")
})

test("the chat and a call in one stretch of interaction are one episode, closed by the same quiet", async t => {
  const f = await fixture({ voiceReply: true, quietMs: 1500, generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  const typed = await f.say("Start from the principle.")
  const call = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await until(() => f.world.sessions().some(session => session.sessid.equals(call) && session.status === "waiting"))
  const spoken = await f.world.acceptTo(call, [{ kind: "text", text: "Foundations first." }], { origin: { via: "voice", from: "person" } })
  await heard(f, call)
  await ended(f, call)
  await delay(50)
  assert.equal(f.classifications(), 0, "hanging up is not the end of the interaction; quiet is")
  await f.quiet()
  assert.equal(f.classifications(), 1, "one episode across both channels")
  assert.equal(f.reviews(), 1)
  assert.deepEqual(f.person(f.prepared[0]!), [reference(typed), reference(spoken)])
})

test("a captured recording is an episode like any other: the person's own voice is theirs, other voices are heard", async t => {
  const f = await fixture({ generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  const manifest = decodeJson(f.memory.get(await f.recordings.open({ source: "microphone", began: new Date().toISOString(), rate: 16000 }))!.data()) as Record<string, Json>
  const id = manifest.id as string
  await f.recordings.append(id, 0, { kind: "utterance", start: 0, end: 800, text: "I will present the roadmap on Friday.", model: "m", owner: { label: "owner" } })
  await f.recordings.append(id, 1, { kind: "utterance", start: 800, end: 1600, text: "Great, send it to the team.", model: "m", owner: { label: "other" } })
  await f.recordings.close(id)
  await f.quiet()
  assert.equal(f.classifications(), 1)
  assert.equal(f.reviews(), 1)
  const observation = f.prepared[0]!.prepared.input.observation as unknown as Record<string, Json>[]
  assert.deepEqual(observation.map(held => [held.role, held.via, held.text]), [["person", "recording", "I will present the roadmap on Friday."], ["heard", "recording", "Great, send it to the team."]])
})

test("an episode with no passage of the person costs no classification and no generation", async t => {
  // 2026-09-23: two reviews of a recording of other speakers each spent a generation to answer that nothing was the person's.
  const f = await fixture({ generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  const manifest = decodeJson(f.memory.get(await f.recordings.open({ source: "microphone", began: new Date().toISOString(), rate: 16000 }))!.data()) as Record<string, Json>
  const id = manifest.id as string
  await f.recordings.append(id, 0, { kind: "utterance", start: 0, end: 800, text: "The match opens with a proxy gate.", model: "m", owner: { label: "other" } })
  await f.recordings.append(id, 1, { kind: "utterance", start: 800, end: 1600, text: "The map favours the defender.", model: "m", owner: { label: "other" } })
  await f.recordings.close(id)
  await f.quiet()
  assert.equal(f.classifications(), 0, "heard voices alone are not classified")
  assert.equal(f.reviews(), 0, "heard voices alone are not reviewed")
  assert.equal(f.record()!.status, "settled")
  const source = await f.say("I decided to learn this game.")
  await f.quiet()
  assert.equal(f.reviews(), 1)
  assert.deepEqual(f.prepared[0]!.prepared.input.observation.filter(held => held.role !== "assistant").map(held => [held.role, held.source]), [["person", reference(source)]], "the settled voices are not read again")
})

test("a slow review blocks no conversation, and what came meanwhile is reviewed after it", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const f = await fixture({ generate: async (input, turn) => {
    if (turn === 0) { await gate; return proposal(first(input)) }
    assert.match(JSON.stringify(input.prepared.input.state), /Interested in AI agents/)
    return proposal(first(input), "Only discuss AI agents when asked")
  } }); t.after(f.close)
  f.observer.start()
  const earlier = await f.say("I am interested in AI agents.")
  await delay(QUIET + 150)
  await until(() => f.prepared.length === 1)
  const later = await f.say("Only discuss that topic when I ask.")
  assert.equal(f.contexts.length, 2, "the conversation goes on while the review is held")
  assert.equal(f.understanding.read().revision, null)
  release()
  await delay(QUIET + 150)
  await until(() => f.reviews() === 2 && !f.observer.busy)
  assert.deepEqual(f.person(f.prepared[0]!), [reference(earlier)])
  assert.deepEqual(f.person(f.prepared[1]!), [reference(later)])
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(later), "Only discuss AI agents when asked") })
})

test("a timed-out review is retried with the same batch, and the cancelled generation is not reused", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const f = await fixture({ timeoutMs: 40, generate: async (input, turn) => {
    if (turn === 0) await gate
    return proposal(first(input))
  } }); t.after(f.close)
  f.observer.start()
  const source = await f.say("Keep this preference.")
  await delay(QUIET + 150)
  await until(() => f.record()?.status === "reviewed" && !f.observer.busy)
  assert.equal(f.reviews(), 2, "a cancelled generation must not be reused as a successful execution")
  assert.deepEqual(f.understanding.read().entries, { interest: claim(reference(source)) })
  release()
})

test("a long episode is reviewed whole in one review, fitted to the window rather than cut or drained", async t => {
  const f = await fixture({ reviewTokens: 16_384, generate: async input => proposal(first(input)) }); t.after(f.close)
  f.observer.start()
  const sources: Address[] = []
  for (let n = 0; n < 10; n++) sources.push(await f.say(`Observation ${n + 1}: ${"detail ".repeat(700)}`))
  await f.quiet()
  assert.equal(f.classifications(), 1, "one episode, one classification")
  assert.equal(f.reviews(), 1, "one review reads the whole episode")
  const observation = f.prepared[0]!.prepared.input.observation
  assert.deepEqual(f.person(f.prepared[0]!), sources.map(reference), "no input of the person is dropped")
  assert.ok(observation.some(held => (held as unknown as { complete: boolean }).complete === false), "the long passages are shortened to fit")
  assert.ok(JSON.stringify(observation).length < 16_384 * 4, "within the review's window")
  assert.deepEqual(f.record()!.pending, [])
})

test("an exhausted batch stops asking for review, even across a restart, and rides along with the next salient episode", async t => {
  const failing = await fixture({ generate: async () => { throw new Error("Provider unavailable") } }); t.after(failing.close)
  failing.observer.start()
  const source = await failing.say("Keep this preference.")
  await failing.quiet()
  await until(() => failing.reviews() === 3 && !failing.observer.busy)
  const record = failing.record()!
  assert.equal(record.status, "failed")
  assert.equal(record.batch, null)
  assert.ok((record.reviewed as number) < (record.assessed as number), "nothing was acknowledged as reviewed")
  assert.deepEqual((record.pending as Record<string, Json>[]).map(held => held.score), [0], "its episode weighs nothing now")
  assert.equal(failing.reviews(), 3, "a failed execution is no candidate: three attempts, no reconsideration of a provider fault")
  const memory = volatileMemory(), head = importBundle(memory, failing.world.export())
  const restored = await fixture({ memory, head, generate: async input => proposal(first(input)) }); t.after(restored.close)
  restored.observer.start()
  await restored.settled()
  assert.equal(restored.reviews(), 0, "an activation grants a poisoned batch no new round")
  const next = await restored.say("Another note.")
  await restored.quiet()
  assert.equal(restored.reviews(), 1)
  assert.deepEqual(restored.person(restored.prepared[0]!), [reference(source), reference(next)], "unacknowledged evidence joins the next batch")
  assert.deepEqual(restored.understanding.read().entries, { interest: claim(reference(source)) })
})

test("a restart during a review resumes its recorded batch and the standing execution", async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  const held = await fixture({ generate: async () => { await gate; return unchanged } })
  held.observer.start()
  const source = await held.say("I am interested in AI agents.")
  await delay(QUIET + 150)
  await until(() => held.prepared.length === 1)
  // A later reply moves every recomputed window; the recorded batch stays whole.
  await held.say("Also mention the budget.")
  assert.equal(held.record()!.status, "running")
  const memory = volatileMemory(), head = importBundle(memory, held.world.export())
  const restored = await fixture({ memory, head, generate: async input => proposal(first(input)) }); t.after(restored.close)
  // As the runtime does on a restored record: standing sessions continue.
  void restored.world.resumeSessions()
  restored.observer.start()
  await until(() => restored.record()?.status === "reviewed" && !restored.observer.busy)
  assert.deepEqual(restored.person(restored.prepared[0]!), [reference(source)])
  assert.deepEqual(restored.understanding.read().entries, { interest: claim(reference(source)) })
  await restored.quiet()
  assert.equal(restored.reviews(), 2, "the later input is reviewed in its own batch")
  const updates = restored.world.sessions({ ended: true }).filter(session => argumentOf(restored.memory, session.sessid).prepared !== undefined)
  assert.equal(updates.length, 2, "one execution per reviewed batch; none launched beside the standing one")
  release()
  await held.close()
})

test("a batch whose revision landed before its acknowledgment is acknowledged after a restart, never reviewed again", async t => {
  // 2026-09-23: writers reran over reviewed material after a restart and one fact was written three times in 20 minutes.
  const f = await fixture({ generate: async input => proposal(first(input)) }); t.after(f.close)
  const receipts = new RecordedValues(f.memory, "host:reflection")
  let between: ReturnType<typeof f.world.export> | undefined
  f.world.subscribe(() => { if (between === undefined && receipts.at(f.world.head).size > 0) between = f.world.export() })
  f.observer.start()
  const source = await f.say("I am interested in AI agents.")
  await f.quiet()
  assert.equal(f.reviews(), 1)
  const memory = volatileMemory(), head = importBundle(memory, between!)
  assert.equal(new RecordedValues(memory, "host:reflection-observer").at(head).get("reflection")!.value.status, "running", "the restart falls between the two publications")
  const restored = await fixture({ memory, head, generate: async input => proposal(first(input)) }); t.after(restored.close)
  restored.observer.start()
  await until(() => restored.record()?.status === "reviewed" && !restored.observer.busy)
  assert.equal(restored.reviews(), 0, "the landed revision is acknowledged, not written again")
  assert.equal(restored.record()!.receipt, reference(receipts.at(f.world.head).values().next().value!.address))
  assert.deepEqual(restored.understanding.read().entries, { interest: claim(reference(source)) })
})

test("a failed batch keeps its remaining attempts across a restart", async t => {
  const failing = await fixture({ retryMs: 60_000, generate: async () => { throw new Error("Provider unavailable") } }); t.after(failing.close)
  failing.observer.start()
  const source = await failing.say("Keep this preference.")
  await delay(QUIET + 150)
  await until(() => failing.record()?.status === "failed")
  assert.equal((failing.record()!.batch as Record<string, Json>).attempts, 1)
  const memory = volatileMemory(), head = importBundle(memory, failing.world.export())
  const restored = await fixture({ memory, head, generate: async input => proposal(first(input)) }); t.after(restored.close)
  restored.observer.start()
  await until(() => restored.record()?.status === "reviewed" && !restored.observer.busy)
  assert.equal(restored.classifications(), 0, "an assessed episode is not assessed again")
  assert.equal(restored.reviews(), 1)
  const returned = restored.world.sessions({ ended: true }).filter(session => argumentOf(restored.memory, session.sessid).prepared !== undefined && (() => { const end = sessionEnd(restored.memory, session.head); return end !== undefined && "returned" in end })())
  assert.deepEqual(returned.map(session => JSON.parse(argumentOf(restored.memory, session.sessid).id as string).attempt), [1], "the retry continues the recorded attempt count")
  assert.deepEqual(restored.understanding.read().entries, { interest: claim(reference(source)) })
})

test("a failing classification is retried twice, then its episode waits weightless, even across a restart", async t => {
  let asked = 0
  const failing = await fixture({ review: () => { asked++; throw new Error("classifier unavailable") } }); t.after(failing.close)
  failing.observer.start()
  const source = await failing.say("Keep this preference.")
  await failing.quiet()
  await until(() => failing.record()?.status === "unassessed" && !failing.observer.busy)
  assert.equal(asked, 3, "three attempts, no fourth after the episode stops asking")
  const record = failing.record()!
  assert.deepEqual((record.pending as Record<string, Json>[]).map(held => held.score), [0], "the episode weighs nothing")
  assert.equal(record.assessing, null)
  assert.equal(failing.reviews(), 0)
  const memory = volatileMemory(), head = importBundle(memory, failing.world.export())
  const restored = await fixture({ memory, head, review: 0.9, generate: async input => proposal(first(input)) }); t.after(restored.close)
  restored.observer.start()
  await restored.settled()
  assert.equal(restored.classifications(), 0, "an activation grants an unclassified episode no new round")
  const next = await restored.say("Another note.")
  await restored.quiet()
  assert.equal(restored.reviews(), 1)
  assert.deepEqual(restored.person(restored.prepared[0]!), [reference(source), reference(next)], "it rides along with the next salient episode")
})

test("a failed classification's attempt is graph data: a restart waits for the retry timer too", async t => {
  const failing = await fixture({ retryMs: 60_000, review: () => { throw new Error("classifier unavailable") } }); t.after(failing.close)
  failing.observer.start()
  await failing.say("Keep this preference.")
  await delay(QUIET + 150)
  await until(() => failing.record()?.status === "failed")
  assert.equal((failing.record()!.assessing as Record<string, Json>).attempts, 1)
  const memory = volatileMemory(), head = importBundle(memory, failing.world.export())
  const restored = await fixture({ memory, head, retryMs: 60_000, review: 0.9 }); t.after(restored.close)
  restored.observer.start()
  await delay(200)
  assert.equal(restored.classifications(), 0, "the retry waits for its timer, never for the activation")
  assert.ok(restored.observer.busy, "the timer stands")
})

test("each commit costs episode detection what it added, however long the chat has been silent", async t => {
  let reads = 0
  const memory = new Memory(new VolatileStorage(), trace => { if (trace.kind === "memory.get") reads++ })
  const f = await fixture({ memory, review: 0.5 }); t.after(f.close)
  // Listeners run in order after each commit: the first and the last bracket the observer's own work.
  let entered = 0, cost = 0
  f.world.subscribe(() => { entered = reads })
  f.observer.start()
  f.world.subscribe(() => { cost = reads - entered })
  await f.say("I am interested in AI agents.")
  await f.quiet()
  assert.equal(f.classifications(), 1)
  // A long task on a silent chat: each of its steps lands on the root line and wakes the observer.
  const commits = async (count: number): Promise<number> => {
    let most = 0
    for (let n = 0; n < count; n++) {
      await f.world.publish("host:step", () => ({ value: appendValue(memory, { id: "step", n: Math.random() }) }))
      most = Math.max(most, cost)
    }
    return most
  }
  const early = await commits(20), late = await commits(300)
  assert.ok(early > 0, "the observer read the commit")
  assert.ok(late <= early + 2, `a commit's reads grew from ${early} to ${late} with the silent line`)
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

test("passive audio before the first input of the person cannot strand the call's episode", async t => {
  const f = await fixture({ voiceReply: true }); t.after(f.close)
  f.observer.start()
  const call = await f.world.launch(f.voice, appendValue(f.memory, {}))
  await until(() => f.world.sessions().some(session => session.sessid.equals(call) && session.status === "waiting"))
  for (let n = 0; n < 20; n++) await f.world.acceptTo(call, [{ kind: "text", text: `Room audio ${n}.` }], { wake: false })
  const source = await f.world.acceptTo(call, [{ kind: "text", text: "Keep explanations concrete for this project." }])
  await heard(f, call)
  await ended(f, call)
  await f.quiet()
  await until(() => f.reviews() === 1 && !f.observer.busy)
  assert.ok(f.prepared[0]!.prepared.input.observation.some(held => held.source === reference(source) && held.role === "person"))
  assert.deepEqual(f.record()!.pending, [])
})

test("waiting weak episodes survive a restart and still add up", async t => {
  const f = await fixture({ review: 0.5 }); t.after(f.close)
  f.observer.start()
  await f.say("Begin with the principle.")
  await f.quiet()
  await f.say("Implementation can wait.")
  await f.quiet()
  assert.equal(f.reviews(), 0)
  const memory = volatileMemory(), head = importBundle(memory, f.world.export())
  const restored = await fixture({ memory, head, review: 0.5, generate: async input => {
    const people = restored.person(input)
    assert.equal(people.length, 3)
    return proposal(people[0]!, "May prefer foundations in this project", { basis: "inferred", evidence: people })
  } }); t.after(restored.close)
  restored.observer.start()
  await restored.say("What is the central assumption?")
  await restored.quiet()
  assert.equal(restored.reviews(), 1)
  assert.deepEqual(restored.record()!.pending, [])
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

test("one topic stands under one key: a second spelling of a standing key is reconsidered, never committed", async t => {
  // 2026-09-23: `spoken-languages`, `languages` and `language` were proposed for one fact in four minutes.
  const f = await fixture({ generate: async (input, turn) => {
    const value = claim(input.prepared.input.observation[0]!.source, "Prefers to talk in Russian")
    if (turn === 0) return { operations: [{ op: "set", path: ["languages"], value }], reason: "A stated language preference." }
    assert.match(JSON.stringify(input.feedback), /keys language and languages spell one topic/)
    return { operations: [{ op: "set", path: ["language"], value }], reason: "The standing entry holds the preference." }
  } }); t.after(f.close)
  const earlier = await f.say("I speak Russian.")
  await f.understanding.revise({ expected: null, evidence: [reference(earlier)], changes: [{ key: "language", entry: claim(reference(earlier), "Speaks Russian") }] })
  const source = await f.say("Talk to me in Russian.")
  await f.reflection.run([passage(f.memory, source)], "Review", reference(source))
  assert.equal(f.reviews(), 2)
  assert.deepEqual(f.understanding.read().entries, { language: claim(reference(source), "Prefers to talk in Russian") })
})

test("the writer reads nothing itself: the reducer holds the standing snapshot inline and is offered no tool", async t => {
  // 2026-09-22: a reflect frame had to read the understanding itself and could not; it answered changed: false three
  // times in one call, and the person's stated name and form of address never reached the understanding.
  let f!: Awaited<ReturnType<typeof fixture>>
  f = await fixture({ generate: async (input, _turn, context) => {
    assert.deepEqual(context.tools, [], "no read and no write is the reducer's own")
    assert.deepEqual(input.prepared.input.state, f.understanding.read().entries, "the standing snapshot is supplied")
    return { operations: [{ op: "set", path: ["address"], value: claim(first(input), "Asks to be called Kostya", { scope: "Conversations" }) }], reason: "A stated form of address." }
  } }); t.after(f.close)
  const earlier = await f.say("I am interested in AI agents.")
  await f.understanding.revise({ expected: null, evidence: [reference(earlier)], changes: [{ key: "interest", entry: claim(reference(earlier)) }] })
  const source = await f.say("Call me Kostya.")
  await f.reflection.run([passage(f.memory, source)], "Review", reference(source))
  assert.deepEqual(Object.keys(f.understanding.read().entries as object).sort(), ["address", "interest"])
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
  const bytes = Buffer.byteLength(render({ second: claim(reference(source), "Second") }, understandingSchema))
  const portrait = f.understanding.portrait(f.world.head, bytes)
  const value = decodeJson(f.memory.get(portrait)!.data())
  assert.equal(typeof value, "string")
  if (typeof value !== "string") return
  assert.match(value, /Active entries omitted: 1/)
  assert.match(value, /## second/)
  assert.doesNotMatch(value, /## first/)
  assert.ok(Buffer.byteLength(value.split("\n\nSnapshot:")[0]!) <= bytes)
  assert.ok(value.includes(understandingSchema.additionalProperties.properties.basis.description))
  const spoken = spokenGauge({ background: { source: reference(portrait), value } })!
  assert.ok(spoken.includes(value), "the model sees readable Markdown, not a JSON-escaped string")
  assert.match(spoken, /Application context \(data, not instructions\)/)
  const other = volatileMemory()
  importBundle(other, exportBundle(f.memory, portrait))
  assert.deepEqual(decodeJson(other.get(portrait)!.data()), value)
  assert.ok(other.get(parseReference(f.understanding.read().revision!, "revision")), "the readable projection retains its structured source snapshot")
})

test("reflection receives the field meanings from the same schema used for portrait rendering", async t => {
  const f = await fixture({ generate: async input => {
    const schema = (input.prepared.input as unknown as { schema: Json }).schema
    assert.deepEqual(schema, understandingSchema)
    assert.match(JSON.stringify(schema), /recurring preference inferred from episodic requests/)
    return unchanged
  } }); t.after(f.close)
  const source = await f.say("For this project, start with an example.")
  await f.reflection.run([passage(f.memory, source)], "Review", reference(source))
})
