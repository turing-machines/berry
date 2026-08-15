import { test } from "node:test"
import assert from "node:assert/strict"
import type { BlockId } from "../../core/codec.ts"
import { FaultError } from "../../core/fault.ts"
import type { LiveByteEvent, LiveWire, ModelContext, ModelEvent, WindowMessage } from "../../ports/model.ts"
import { MODEL_REJECTED } from "../../ports/model.ts"
import { GeminiLive } from "../../adapters/model/gemini/live.ts"
import type { GeminiConnect } from "../../adapters/model/gemini/live.ts"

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
    { name: "sys_send", description: "the hand", input: { type: "object" } },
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
  const dialect = new GeminiLive({ apiKey: "offline-test", connect })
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

const drain = async (turn: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> => {
  const out: ModelEvent[] = []
  for await (const event of turn) out.push(event)
  return out
}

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
  assert.deepEqual(config.inputAudioTranscription.languageHints.languageCodes, ["en-US"])
  assert.equal(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Puck")

  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "the opening ask")]), controller.signal))
  await sleep(5)
  const delivered = vendor().sent.find(([kind]) => kind === "content")
  assert.ok(delivered !== undefined && delivered[1].turnComplete === true, "the fresh tail provokes: turnComplete true")
  assert.ok(JSON.stringify(delivered![1].turns).includes("the opening ask"))
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "hej " } } })
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "hej" }, turnComplete: true } })
  const events = await turning
  assert.deepEqual(
    events.map((event) => event.kind),
    ["text", "text", "end"],
    "the vendor turn IS the pass: transcript increments as text deltas, one terminal end",
  )
  wire.close()
})

test("freshness rides the seen tip: the second turn delivers only what landed after the first; the session's own witness is never re-sent (self-echo)", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  const first = userMsg("sha256:w1", "the opening ask")
  const turning1 = drain(wire.turn(contextOf([first]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "hello" }, turnComplete: true } })
  await turning1

  // The caller SPEAKS: input transcription settles into the byte
  // plane — the keyboard; the machine lands it as ingress and the
  // next pass carries it back in the window tail.
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "find me " } } })
  vendor().cb.onmessage({ serverContent: { inputTranscription: { text: "posters" } } })
  await until(() => bytes.some((event) => event.kind === "transcript" && event.text === "find me posters"))

  const sends = vendor().sent.length
  const turning2 = drain(
    wire.turn(contextOf([first, { id: "sha256:w2" as BlockId, message: { role: "assistant", parts: [{ kind: "text", text: "hello" }] }, projected: [{ kind: "text", text: "hello" }] }, userMsg("sha256:w3", "find me posters")]), controller.signal),
  )
  await sleep(5)
  const fresh = vendor().sent.slice(sends).filter(([kind]) => kind === "content")
  assert.equal(fresh.length, 0, "the session already HEARD its own transcript — nothing re-sends, no double input")
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "searching" }, turnComplete: true } })
  const events = await turning2
  assert.ok(events.some((event) => event.kind === "text" && event.delta === "searching"))
  wire.close()

  async function until(condition: () => boolean, ms = 3000): Promise<void> {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (condition()) return
      await sleep(10)
    }
    assert.fail("condition never held")
  }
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
  vendor().cb.onmessage({ serverContent: { outputTranscription: { text: "handed" }, turnComplete: true } })
  await turning2
  wire.close()
})

test("the byte plane: chunks wear the minted item, a cut stops nothing twice, the input coalesces rated, the end lands exactly once", async () => {
  const { wire, bytes, vendor, controller } = await rig()
  const turning = drain(wire.turn(contextOf([userMsg("sha256:w1", "speak")]), controller.signal))
  await sleep(5)
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.from([0, 1]).toString("base64") } }, { text: "}" }] } } })
  vendor().cb.onmessage({ serverContent: { interrupted: true } })
  vendor().cb.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: "AAA=" } }] } } })
  vendor().cb.onmessage({ serverContent: { turnComplete: true } })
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
  const dialect = new GeminiLive({ apiKey: "offline-test", connect: async () => ({ sendClientContent() {}, sendRealtimeInput() {}, close() {} }) })
  await assert.rejects(
    (async () => {
      for await (const _ of dialect.generate()) void _
    })(),
    (error: unknown) => error instanceof FaultError && error.fault.code === MODEL_REJECTED,
  )
  assert.equal(await dialect.liveCapable({ provider: "gemini", model: "gemini-3.1-flash-live-preview" }), true, "the -live family streams")
  assert.equal(await dialect.liveCapable({ provider: "gemini", model: "gemini-2.5-flash-native-audio-latest" }), true, "the native-audio family streams too")
  assert.equal(await dialect.liveCapable({ provider: "gemini", model: "gemini-3-flash" }), false)
})
