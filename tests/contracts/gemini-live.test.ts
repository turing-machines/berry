import { test } from "node:test"
import assert from "node:assert/strict"
import type { BlockId } from "../../core/codec.ts"
import { FaultError } from "../../core/fault.ts"
import type { LiveByteEvent, LiveWire, ModelContext, ModelEvent, WindowMessage } from "../../ports/model.ts"
import { MODEL_REJECTED } from "../../ports/model.ts"
import { GeminiLive } from "../../adapters/model/gemini/live.ts"
import type { GeminiConnect } from "../../adapters/model/gemini/live.ts"
import { loadCatalogDir } from "../../adapters/model/catalog.ts"
import { fileURLToPath } from "node:url"

/**
 * The Gemini Live dialect against a scripted session (§10.21,
 * docs/LIVE.md): a model TURN is a PASS — the wire's `turn` delivers
 * the context's fresh tail and yields the vendor turn as ordinary
 * ModelEvents; the byte plane runs beside it. Every law proves
 * offline: transcript settling, the self-echo skip, order-paired tool
 * responses, the seen-tip freshness cut, the mortal wire's invisible
 * rotation, and the byte plane's exactly-once end.
 */

const sleep = (ms: number): Promise<void> => new Promise((tick) => setTimeout(tick, ms))

type Scripted = {
  sent: [string, any][]
  cb: { onmessage: (m: any) => void; onerror?: (e: unknown) => void; onclose?: (e: unknown) => void }
  closed: boolean
  config: any
  model: string
}

const userMsg = (id: string, text: string): WindowMessage => ({
  id: id as BlockId,
  message: { role: "user", parts: [{ kind: "text", text }] },
  projected: [{ kind: "text", text }],
})

const contextOf = (window: readonly WindowMessage[]): ModelContext => ({
  system: [{ kind: "text", text: "You are the voice of this line" }],
  window,
  brief: "",
  tools: [
    // The one value dialect: `value` is DELIBERATELY typeless (literal,
    // block id or standing key) — the live vendor refuses untyped calls
    // silently, so the absorber must name a concrete type.
    {
      name: "sys_send",
      description: "the hand",
      input: {
        type: "object",
        properties: { to: { type: "string" }, value: { description: "the delivery — literal content, a block id or a standing key" } },
        required: ["to", "value"],
      },
    },
    // The silent-hang class: a `const` and an `additionalProperties`
    // in a declared schema — the vendor's dialect holds neither.
    {
      name: "sys_spawn",
      description: "spawn",
      input: {
        type: "object",
        properties: { view: { type: "object", properties: { transport: { const: "attach" } }, required: ["transport"], additionalProperties: false } },
      },
    },
  ],
  carry: null,
})

type Rig = Readonly<{
  wire: LiveWire
  bytes: LiveByteEvent[]
  dials: Scripted[]
  vendor: () => Scripted
  controller: AbortController
}>

const rig = async (): Promise<Rig> => {
  const dials: Scripted[] = []
  const connect: GeminiConnect = async ({ model, config, callbacks }) => {
    const scripted: Scripted = { sent: [], cb: callbacks, closed: false, config, model }
    dials.push(scripted)
    return {
      sendClientContent: (p: any) => scripted.sent.push(["content", p]),
      sendRealtimeInput: (p: any) => scripted.sent.push(["realtime", p]),
      sendToolResponse: (p: any) => scripted.sent.push(["tool", p]),
      close: () => {
        scripted.closed = true
        callbacks.onclose?.({ reason: "closed" })
      },
    }
  }
  const dialect = new GeminiLive({ apiKey: "offline-test", connect, quietMs: 40, graceMs: 15 })
  const controller = new AbortController()
  const wire = await dialect.live(
    { model: { provider: "gemini", model: "gemini-test-live" }, params: { language: "en-US", voice: "Puck" } },
    contextOf([]),
    controller.signal,
  )
  const bytes: LiveByteEvent[] = []
  void (async () => {
    for await (const event of wire.events) bytes.push(event)
  })()
  return { wire, bytes, dials, vendor: () => dials.at(-1)!, controller }
}

/** Drains a pass under a WALL — a hung turn must fail the witness in
 * seconds, never hold the test process alive forever (a mutant once
 * pinned `node --test` for five minutes on one silent await). */
const drain = (turn: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> =>
  Promise.race([
    (async () => {
      const out: ModelEvent[] = []
      for await (const event of turn) out.push(event)
      return out
    })(),
    new Promise<never>((_, reject) => {
      const wall = setTimeout(() => reject(new Error("the pass never settled — a hung turn")), 5000)
      wall.unref?.()
    }),
  ])

test("the session opens on the head's own table and physics; a TURN delivers the fresh tail turnComplete-true and yields the vendor turn as an ordinary pass", async () => {
  const { wire, dials, vendor, controller } = await rig()
  const config = dials[0]!.config
  assert.ok(String(config.systemInstruction.parts[0].text).includes("You are the voice"), "the system region is the instruction")
  assert.equal(config.tools[0].functionDeclarations[0].name, "sys_send", "the head's own filtered table declares — frozen at open")
  // §17.1: the vendor's schema dialect is a NARROW subset and an
  // unsupported keyword HANGS the handshake silently (witnessed live:
  // one `const` froze connect forever) — the absorber renders every
  // declaration into the subset: const becomes enum, the rest drops.
  const spawnDeclared = JSON.stringify(config.tools[0].functionDeclarations[1].parameters)
  assert.ok(!spawnDeclared.includes("const") && !spawnDeclared.includes("additionalProperties"), "unsupported keywords never reach the wire")
  assert.ok(spawnDeclared.includes('"enum":["attach"]'), "a const survives as a one-value enum")
  // §17.1's second family: a TYPELESS value leaf once made the vendor
  // reject every sys_send call SILENTLY — the model apologized for a
  // tool call that never reached the wire, and the record held neither
  // the call nor a refusal.
  const sendValue = config.tools[0].functionDeclarations[0].parameters.properties.value
  assert.equal(sendValue.type, "string", "a typeless leaf declares the value dialect's own string form")
  assert.ok(String(sendValue.description).includes("standing key"), "the teaching description survives the absorber")
  // The language pins BOTH planes (SDK-declared fields: transcription
  // languageCodes, synthesis languageCode) — unpinned ASR auto-detects
  // per utterance and once read one Russian caller as Japanese.
  assert.deepEqual(config.inputAudioTranscription.languageCodes, ["en-US"])
  assert.equal(config.speechConfig.languageCode, "en-US")
  assert.equal(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Puck")

  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "the opening ask")]), controller.signal))
  await sleep(5)
  const delivered = vendor().sent.find(([kind]) => kind === "content")
  assert.ok(delivered !== undefined && delivered[1].turnComplete === true, "the fresh tail provokes: turnComplete true")
  assert.ok(JSON.stringify(delivered![1].turns).includes("the opening ask"))
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "hej " } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "hej", finished: true }, generationComplete: true } })
  const events = await turning
  assert.deepEqual(
    events.map((event) => event.kind),
    ["text", "text", "end"],
    "the vendor turn IS the pass: transcript increments as text deltas, one terminal end",
  )
  wire.close()
})

test("§10.20 THE PROVIDER'S WORD ON SPEND: every usageMetadata folds into the pass's end event and drains per pass — the meter once gauged the whole live modality as free", async () => {
  const { wire, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:u1", "count for me")]), controller.signal))
  await sleep(5)
  // Usage rides ANY message shape — a content tail, a bare statement —
  // and every statement accumulates into the pass that consumed it.
  vendor().cb.onmessage({ usageMetadata: { promptTokenCount: 7, responseTokenCount: 3 }, serverContent: { outputTranscription: { text: "one " } } })
  vendor().cb.onmessage({ usageMetadata: { promptTokenCount: 2, responseTokenCount: 5, thoughtsTokenCount: 4 } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "two", finished: true }, generationComplete: true } })
  const events = await turning
  const endEvent = events.at(-1)
  assert.ok(endEvent !== undefined && endEvent.kind === "end")
  assert.deepEqual(endEvent.usage, { input: 9, output: 8, reasoning: 4 }, "stated spend rides the end — never null while the provider spoke")
  // Drained per pass: the next turn starts at zero, and a provider
  // that stated nothing stays an honest null — never a stale carry.
  const second = drain(wire.turn(contextOf([userMsg("sha256:u2", "again")]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "three", finished: true }, generationComplete: true } })
  const nextEnd = (await second).at(-1)
  assert.ok(nextEnd !== undefined && nextEnd.kind === "end" && nextEnd.usage === null, "unstated spend is null, never a stale carry")
  wire.close()
})

const until = async (condition: () => boolean, ms = 3000): Promise<void> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (condition()) return
    await sleep(10)
  }
  assert.fail("condition never held")
}

test("THE ANSWER NAMES THE UTTERANCE'S END: gathered input settles as ONE witness the moment the vendor starts answering — no timer splits a phrase mid-flight", async () => {
  // The dump's law: input transcription carries no boundary of its
  // own (`finished` never arrives); the vendor answers because it
  // heard the caller finish.
  const { wire, bytes, vendor, controller } = await rig()
  const first = userMsg("sha256:w1", "the opening ask")
  const turning1 = drain(wire.turn(contextOf([first]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "hello" }, generationComplete: true } })
  await turning1

  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "find me " } } })
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "posters" } } })
  assert.ok(!bytes.some((event) => event.kind === "transcript"), "no timer settles a phrase mid-flight")
  // The vendor STARTS ANSWERING — the whole gathered utterance settles
  // as one witness, and the answer flows for the witness's own pass.
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "searching" } } })
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "find me posters"))
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })

  const sends = vendor().sent.length
  const turning2 = drain(
    wire.turn(contextOf([first, { id: "sha256:w2" as BlockId, message: { role: "assistant", parts: [{ kind: "text", text: "hello" }] }, projected: [{ kind: "text", text: "hello" }] }, userMsg("sha256:w3", "find me posters")]), controller.signal),
  )
  const events = await turning2
  const fresh = vendor().sent.slice(sends).filter(([kind]) => kind === "content")
  assert.equal(fresh.length, 0, "the session already HEARD its own transcript — nothing re-sends, no double input")
  assert.ok(events.some((event) => event.kind === "text" && event.delta === "searching"), "the witness's pass drains the answer it rode in on")
  wire.close()
})

test("generationComplete CLOSES THE TEXT PLANE EXACTLY — turnComplete, trailing by seconds, splits no answer (the dump's law: no text ever follows generationComplete)", async () => {
  const { wire, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "how are you")]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] }, outputTranscription: { text: "I am " } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "doing " } } })
  await sleep(60) // pauses past every deleted timer split nothing
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "great today" } } })
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  // The window's turnComplete trails by seconds — by then the seam has
  // already closed the generation; the straggler is a no-op.
  vendor().cb.onmessage({ serverContent: { turnComplete: true } })
  const events = await turning
  const text = events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(text, "I am doing great today", "one generated answer is ONE turn — closed exactly at generationComplete")
  assert.equal(events.filter((event) => event.kind === "end").length, 1)
  wire.close()
})

test("PRODUCTION VENDORS OMIT finished: input settles by transcription quiet — a witness waiting for the flag alone never settled once on a live call", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "are we " } } })
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "still on" } } })
  // NO finished ever arrives — the quiet fallback settles the whole
  // gathered phrase as ONE witness.
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "are we still on"))
  assert.equal(bytes.filter((event) => event.kind === "transcript").length, 1, "one utterance, one witness")
  void wire.turn(contextOf([]), controller.signal)
  wire.close()
})

test("PRODUCTION VENDORS OMIT finished: the turn closes by transcription quiet after turnComplete — a turn waiting for the flag alone stayed open forever and the silence wall killed every pass", async () => {
  const { wire, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "hello")]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] }, outputTranscription: { text: "hi " } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "there" } } })
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  // NO finished ever arrives — the tail quiet closes the text plane
  // and the pass settles with the whole answer.
  const events = await turning
  const text = events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(text, "hi there")
  wire.close()
})

test("a bare-audio turn does not exist for the pass plane — draining it would settle a pass EMPTY and the ladder once taught a healthy line into rest", async () => {
  const { wire, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "speak up")]), controller.signal))
  await sleep(5)
  // Barge-in physics: chunks flow, the transcript finishes empty after
  // generation — it must vanish, not end the pass empty.
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] } } })
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { finished: true } } })
  await sleep(10)
  // The REAL answer follows; the pass lands it — never the bare husk.
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "here now", finished: true }, generationComplete: true } })
  const events = await turning
  assert.ok(events.some((event) => event.kind === "text" && event.delta === "here now"))
  assert.ok(events.filter((event) => event.kind === "end").length === 1)
  wire.close()
})

test("UNANSWERED input settles at its structural boundary and replays as text — the sound the vendor ignored provokes through the one delivery road", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "are you there", finished: true } } })
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "are you there"))

  const sends = vendor().sent.length
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "are you there")]), controller.signal))
  await until(() => vendor().sent.slice(sends).some(([kind]) => kind === "content"))
  const delivered = vendor().sent.slice(sends).find(([kind]) => kind === "content")
  assert.ok(delivered !== undefined && JSON.stringify(delivered[1].turns).includes("are you there"), "an unanswered witness is NOT skipped — it delivers and provokes")
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "yes, here", finished: true }, generationComplete: true } })
  const events = await turning
  assert.ok(events.some((event) => event.kind === "text" && event.delta === "yes, here"))
  wire.close()
})

test("A RECEIVED ANSWER IS NEVER RE-PROVOKED: a flowing answer is awaited to the vendor's own boundary and no replay ever fires — a mid-answer replay once doubled the voice and barged in on itself", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "tell me a story", finished: true } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "Once upon a time" } } })
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "tell me a story"))

  const sends = vendor().sent.length
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "tell me a story")]), controller.signal))
  await sleep(120) // three replay walls of mid-answer silence
  assert.equal(vendor().sent.slice(sends).filter(([kind]) => kind === "content").length, 0, "a received answer is final — never re-provoked")
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  const events = await turning
  const text = events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(text, "Once upon a time")
  wire.close()
})

test("A LIVING ANSWER IS NEVER CUT BY SILENCE: the model may pause mid-sentence past every timer — the vendor's boundary alone splits answers, so speech and record cannot disagree", async () => {
  // Witnessed live: a content-quiet split one spoken answer; its tail
  // landed as the "answer" to the NEXT utterance and every later pair
  // shifted — the voice said one thing, the record wrote another.
  const { wire, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "how are you")]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "I'm here, glad to chat " } } })
  await sleep(120) // a THINKING PAUSE far past the quiet — no timer may cut it
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "and how can I help today?" } } })
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  const events = await turning
  const text = events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(text, "I'm here, glad to chat and how can I help today?", "one spoken answer is ONE block — the pause split nothing")
  wire.close()
})

test("AUDIO IS THE EARLIEST ANSWER: flowing chunks hold the replay wall — a replay fired mid-answer once made the vendor cut its own voice and start the same answer over", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "just chatting with you", finished: true } } })
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "just chatting with you"))

  const sends = vendor().sent.length
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "just chatting with you")]), controller.signal))
  // The answer's SOUND flows while its transcription lags far past the
  // wall — chunks alone must hold the replay.
  for (let i = 0; i < 6; i++) {
    vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] } } })
    await sleep(20)
  }
  assert.equal(vendor().sent.slice(sends).filter(([kind]) => kind === "content").length, 0, "sound is the answer — no replay barges in on it")
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "Got it! Always happy to chat.", finished: true }, generationComplete: true } })
  const events = await turning
  assert.ok(events.some((event) => event.kind === "text" && event.delta === "Got it! Always happy to chat."))
  wire.close()
})

test("A VENDOR FALSE START DIES UNRECORDED — AND UNHEARD: a generation cancelled within the grace reaches neither the pass nor the door; its whole restart is the one block and the one sound (the vendor cancels its own just-started answers deterministically in the field)", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "hello there")]), controller.signal))
  await sleep(5)
  // The vendor starts answering, cancels within a breath (its own
  // end-of-speech thrash) and restarts the same sentence whole.
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] }, outputTranscription: { text: "Hi! I'm" } } })
  vendor().cb.onmessage({ serverContent: { interrupted: true } })
  vendor().cb.onmessage({ serverContent: { turnComplete: true } })
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] }, outputTranscription: { text: "Hi! I'm right here." } } })
  await sleep(30) // the restart outlives the grace
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  const events = await turning
  const text = events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(text, "Hi! I'm right here.", "the false start left no truncated block — the restart is the one answer")
  await sleep(10)
  // ONE FATE FOR SOUND AND RECORD: the false start's audio held within
  // the grace and died with it — the door heard only the restart, and
  // no cut rides out for sound nobody received (the audible stutter of
  // playing-then-cutting was the last live scar of this class).
  const chunks = bytes.filter((event): event is { kind: "chunk"; item: string; bytes: Uint8Array } => event.kind === "chunk")
  assert.ok(chunks.length > 0 && chunks.every((chunk) => chunk.item === "t2"), "the false start's sound never reached the door")
  assert.ok(!bytes.some((event) => event.kind === "cut"), "nothing sounded, so nothing is cut")
  wire.close()
})

test("A SEASONED ANSWER TRUNCATES HONESTLY: a real barge-in past the grace lands what was heard", async () => {
  const { wire, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "tell me more")]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] }, outputTranscription: { text: "There are three things " } } })
  await sleep(30) // past the grace: the caller is really hearing this
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "worth knowing" } } })
  vendor().cb.onmessage({ serverContent: { interrupted: true } })
  const events = await turning
  const text = events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(text, "There are three things worth knowing", "a heard answer stands truncated — the record says what sounded")
  wire.close()
})

test("A SILENT VENDOR HEARS THE WITNESS AGAIN: a pass whose answer died bare replays the skipped witness as text once instead of waiting forever", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  // The utterance is ANSWERED (a turn opens) — but the answer dies
  // bare under a barge-in: nothing remains for the witness's pass.
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "hello hi", finished: true } } })
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] } } })
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { finished: true } } })
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "hello hi"))

  const sends = vendor().sent.length
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "hello hi")]), controller.signal))
  // One vendor-quiet later the witness replays as text — the one
  // delivery road — and the provoked answer settles the pass.
  await until(() => vendor().sent.slice(sends).some(([kind, payload]) => kind === "content" && JSON.stringify(payload.turns).includes("hello hi")))
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "hi!", finished: true }, generationComplete: true } })
  const events = await turning
  assert.ok(events.some((event) => event.kind === "text" && event.delta === "hi!"))
  wire.close()
})

test("SETTLED ANSWERS NEVER QUEUE BEHIND A PASS: one pass lands every finished turn and stops before the living one — a buffered leftover once shifted every later pair by one", async () => {
  const { wire, vendor, controller } = await rig()
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "first answer ", finished: true }, generationComplete: true } })
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] }, outputTranscription: { text: "second answer", finished: true }, generationComplete: true } })
  // The THIRD answer is still LIVING — a pass must not wait for it.
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] }, outputTranscription: { text: "third " } } })

  const first = await drain(wire.turn(contextOf([]), controller.signal))
  const words = (events: readonly ModelEvent[]): string =>
    events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(words(first), "first answer second answer", "every settled answer lands NOW — nothing queues to shift the next pair")

  const second = drain(wire.turn(contextOf([]), controller.signal))
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "answer", finished: true }, generationComplete: true } })
  assert.equal(words(await second), "third answer", "the living turn stayed whole for its own pass")
  wire.close()
})

test("THE WIRE SPEAKS WORDS, NOT ENVELOPES: a delivery envelope renders as the caller's words and matches its ASR witness — the unmatched envelope once re-sent mid-answer read as a barge-in and cancelled every just-started answer at ~380 ms, deterministically", async () => {
  const { wire, vendor, controller } = await rig()
  // The caller speaks; the answer names the utterance's end — the
  // witness settles the instant the answer opens.
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "hello there" } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "Hi, " } } })
  // The machine's ingress lands the transcript and wakes a pass whose
  // window tail carries the DELIVERY ENVELOPE — the projected message
  // reference — never a bare text part.
  const envelope: WindowMessage = {
    id: "sha256:w7" as BlockId,
    message: { role: "user", parts: [{ kind: "text", text: "hello there" }] },
    projected: [{ kind: "json", value: { block: "sha256:w7", preview: "message", parts: [{ kind: "text", text: "hello there" }] } }],
  }
  const sends = vendor().sent.length
  const turning = drain(wire.turn(contextOf([envelope]), controller.signal))
  await sleep(60) // several replay walls of mid-answer time
  assert.equal(vendor().sent.slice(sends).filter(([kind]) => kind === "content").length, 0, "the witness matched THROUGH the envelope — nothing re-sends mid-answer, the vendor never hears its own line echo")
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "there!" } } })
  vendor().cb.onmessage({ serverContent: { generationComplete: true } })
  const events = await turning
  const text = events.filter((event): event is { kind: "text"; delta: string } => event.kind === "text").map((event) => event.delta).join("")
  assert.equal(text, "Hi, there!", "the flowing answer drains whole into the witness's own pass")
  wire.close()
})

test("a self-echo witness is consumed once — equal later words remain real input instead of a standing text filter", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "hello again", finished: true } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "heard once", finished: true }, generationComplete: true } })
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "hello again"))
  await drain(wire.turn(contextOf([userMsg("sha256:w1", "hello again")]), controller.signal))

  const sends = vendor().sent.length
  const second = drain(
    wire.turn(
      contextOf([
        userMsg("sha256:w1", "hello again"),
        { id: "sha256:w2" as BlockId, message: { role: "assistant", parts: [{ kind: "text", text: "heard once" }] }, projected: [{ kind: "text", text: "heard once" }] },
        userMsg("sha256:w3", "hello again"),
      ]),
      controller.signal,
    ),
  )
  await until(() => vendor().sent.slice(sends).some(([kind, payload]) => kind === "content" && JSON.stringify(payload.turns).includes("hello again")))
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "heard twice", finished: true }, generationComplete: true } })
  assert.ok((await second).some((event) => event.kind === "text" && event.delta === "heard twice"))
  wire.close()
})

test("an aborted pass releases its vendor waiter — the next pass receives progress on the one wake slot", async () => {
  const { wire, vendor } = await rig()
  const firstSignal = new AbortController()
  const first = drain(wire.turn(contextOf([userMsg("sha256:w1", "wait")]), firstSignal.signal))
  await sleep(5)
  firstSignal.abort()
  assert.deepEqual(await first, [])

  const secondSignal = new AbortController()
  const second = drain(wire.turn(contextOf([userMsg("sha256:w1", "wait")]), secondSignal.signal))
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "continued", finished: true }, generationComplete: true } })
  assert.ok((await second).some((event) => event.kind === "text" && event.delta === "continued"))
  wire.close()
})

test("tool calls end the pass for dispatch and pair to their results BY ORDER on the next turn — provider ids stay transient adapter state", async () => {
  const { wire, vendor, controller } = await rig()
  const first = userMsg("sha256:w1", "hand it over")
  const turning1 = drain(wire.turn(contextOf([first]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ toolCall: { functionCalls: [{ id: "fc9", name: "sys_send", args: { to: "main", value: "x" } }] } })
  const events1 = await turning1 // the CALL_SETTLE quiet ends the pass so settlement can dispatch
  assert.ok(events1.some((event) => event.kind === "call" && event.tool === "sys_send"), "the vendor call is an ordinary pass call")

  // The next turn's window tail carries the RESULT — the dialect pairs
  // it back by emission order, wearing the vendor-minted id.
  const resultEntry: WindowMessage = {
    id: "sha256:w4" as BlockId,
    message: { role: "tool_result", call: "sha256:c1" as BlockId, status: "ok", extension: {} },
    rendered: { head: "main" },
  }
  const turning2 = drain(wire.turn(contextOf([first, resultEntry]), controller.signal))
  await sleep(5)
  const answered = vendor().sent.find(([kind]) => kind === "tool")
  assert.ok(answered !== undefined && answered[1].functionResponses[0].id === "fc9", "the result pairs by ORDER and rides the vendor id")
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "handed", finished: true }, generationComplete: true } })
  await turning2
  wire.close()
})

test("the byte plane: chunks wear the minted item, a cut stops nothing twice, the input coalesces rated, the end lands exactly once", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "speak")]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.from([0, 1]).toString("base64") } }, { text: "}" }] } } })
  await sleep(30) // the item outlives the grace — the caller is really hearing it
  vendor().cb.onmessage({ serverContent: { interrupted: true } })
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "cut short", finished: true }, generationComplete: true } })
  await turning
  const chunks = bytes.filter((event) => event.kind === "chunk")
  assert.equal(chunks.length, 1, "a cut item streams no further chunks")
  assert.equal((chunks[0] as { item: string }).item, "t1")
  assert.ok(bytes.some((event) => event.kind === "cut"), "the cut is named on the byte plane")

  wire.input(new Uint8Array(500))
  assert.ok(!vendor().sent.some(([kind]) => kind === "realtime"), "a lone small chunk waits")
  wire.input(new Uint8Array(1500))
  const flushed = vendor().sent.find(([kind]) => kind === "realtime")
  assert.ok(flushed !== undefined && flushed[1].audio.mimeType === "audio/pcm;rate=16000", "one message carries the batch, rated")

  wire.close()
  wire.close() // idempotent
  await sleep(5)
  assert.equal(bytes.filter((event) => event.kind === "end").length, 1, "one terminal end, exactly once")
})

test("the wire is mortal, the session is not: goAway rotates to a resumed wire invisibly", async () => {
  const { wire, bytes, dials, vendor } = await rig()
  vendor().cb.onmessage({ sessionResumptionUpdate: { resumable: true, newHandle: "h1" } })
  const old = vendor()
  old.cb.onmessage({ goAway: {} })
  await sleep(10)
  assert.equal(dials.length, 2, "goAway dials a fresh wire")
  assert.equal(dials[1]!.config.sessionResumption.handle, "h1", "the fresh wire resumes from the handle")
  assert.ok(old.closed, "the superseded wire is closed")
  assert.ok(!bytes.some((event) => event.kind === "end"), "the wire above never learns the seam")
  wire.close()
})

test("the chat verb refuses teachably and the zoo states live families — the model registry stays one", async () => {
  const sheet = (await loadCatalogDir(fileURLToPath(new URL("../../catalog", import.meta.url)))).get("gemini")
  assert.ok(sheet !== undefined, "the shipped catalog carries a gemini sheet")
  const dialect = new GeminiLive({ apiKey: "offline-test", sheet, connect: async () => ({ sendClientContent() {}, sendRealtimeInput() {}, sendToolResponse() {}, close() {} }) })
  await assert.rejects(
    (async () => {
      for await (const _ of dialect.generate()) void _
    })(),
    (error: unknown) => error instanceof FaultError && error.fault.code === MODEL_REJECTED,
  )
  assert.equal((await dialect.card({ provider: "gemini", model: "gemini-3.1-flash-live-preview" }))?.live, true, "the -live family streams")
  assert.equal((await dialect.card({ provider: "gemini", model: "gemini-2.5-flash-native-audio-latest" }))?.live, true, "the native-audio family streams too")
  assert.equal(await dialect.card({ provider: "gemini", model: "gemini-3-flash" }), undefined, "an unknown model has no card — neither live nor sighted")
})
