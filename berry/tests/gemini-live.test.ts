import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { once } from "node:events"
import { WebSocketServer, type WebSocket } from "ws"
import { ModelCatalog, ModelFactory } from "./fixtures/live-models.ts"
import type { Context, LiveEvent, LiveSession, LiveSpeaker, LiveTurns } from "../model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Machine } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { MessageTool, SEND_DEFINITION } from "../world/message-tool.ts"

type Event = Record<string, any>
const input = (address: string, text: string) => ({ role: "user" as const, address, content: [{ kind: "text" as const, text }] })
const context = (messages: Context["messages"] = [], tools: Context["tools"] = []): Context => ({ request: "fixture", system: "Keep voice replies brief", messages, tools, addresses: [] })
const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error("Gemini fixture condition timed out")
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function fixture(t: TestContext, initial = context(), options: { setup?: boolean; timeoutMs?: number; turns?: LiveTurns; keepaliveMs?: number; onInput?: (text: string) => string | Promise<string> } = {}) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const messages: { event: Event; socket: WebSocket }[] = []
  const events: LiveEvent[] = []
  const inputs: string[] = []
  const speakers: (LiveSpeaker | undefined)[] = []
  const peers: WebSocket[] = []
  let session: LiveSession | undefined
  server.on("connection", socket => {
    peers.push(socket)
    socket.on("message", data => {
      const event = JSON.parse(data.toString()) as Event
      messages.push({ event, socket })
      if (event.setup && options.setup !== false) socket.send(JSON.stringify({ setupComplete: {} }))
    })
  })
  t.after(async () => {
    session?.close()
    for (const peer of server.clients) peer.terminate()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  })
  const catalog = ModelCatalog.fromText(`providers: {p: {protocol: gemini, auth_env: KEY, base_url: 'http://127.0.0.1:${address.port}'}}
models: {voice: {provider: p, wire: gemini-3.1-flash-live-preview, interaction: live, max_output: 128, modalities: {input: [text, audio, image, video], output: [text, audio]}}}`)
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: { KEY: "fixture-key" } }), maxAttempts: 1, maxRequestBytes: 65536, timeoutMs: options.timeoutMs ?? 3000, fetch: globalThis.fetch })
  const opening = factory.openLive("voice", { context: initial, maxDurationMs: 15000, ...(options.turns === undefined ? {} : { turns: options.turns }), ...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
    onEvent: event => events.push(event), onInput: (text, speaker) => { inputs.push(text); speakers.push(speaker); return options.onInput?.(text) ?? `speech-${inputs.length}` } }).then(value => { session = value; return value })
  const next = async (key: string) => {
    await until(() => messages.some(message => key in message.event))
    return messages.splice(messages.findIndex(message => key in message.event), 1)[0]!
  }
  const send = (event: Event, peer = peers.at(-1)!) => peer.send(JSON.stringify(event))
  const finish = (text: string, peer?: WebSocket) => send({ serverContent: {
    modelTurn: { role: "model", parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQACAA==" } }] },
    outputTranscription: { text }, generationComplete: true, turnComplete: true,
  }, usageMetadata: { promptTokenCount: 10, responseTokenCount: 6, promptTokensDetails: [{ modality: "AUDIO", tokenCount: 8 }], responseTokensDetails: [{ modality: "AUDIO", tokenCount: 4 }] } }, peer)
  return { opening, next, send, finish, events, inputs, speakers, peers, messages }
}

test("manual turns: the provider's own activity detection and transcription are off, words heard beside the session are recorded and never re-sent, and a generation with new words in view takes the turn", async t => {
  const f = await fixture(t, context(), { turns: "manual" })
  const session = await f.opening
  const setup = (await f.next("setup")).event.setup
  assert.deepEqual(setup.realtimeInputConfig, { automaticActivityDetection: { disabled: true }, activityHandling: "START_OF_ACTIVITY_INTERRUPTS", turnCoverage: "TURN_INCLUDES_ONLY_ACTIVITY" })
  assert.equal(setup.inputAudioTranscription, undefined, "the words come from the owner's own transcript, not the provider's")
  session.input(new Uint8Array([1, 0, 2, 0]))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(!f.messages.some(message => message.event.realtimeInput?.audio), "between turns nothing streams to the provider: the owner hears the room")
  const legend = new Uint8Array(4000).fill(7), question = new Uint8Array(36_000).fill(9)
  await session.spoken!("the legend of StarCraft", "other", legend)
  assert.deepEqual(f.inputs, ["the legend of StarCraft"]); assert.deepEqual(f.speakers, ["other"])
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(!f.messages.some(message => message.event.realtimeInput?.activityStart || message.event.realtimeInput?.activityEnd), "words spoken beside the session name no turn by themselves: the machine does, by waking it")
  await session.spoken!("Are you there?", "owner", question)
  const reply = session.generate(context([input("speech-1", "the legend of StarCraft"), input("speech-2", "Are you there?")]))
  const start = await f.next("realtimeInput")
  assert.ok(start.event.realtimeInput.activityStart, "the owner's turn opens")
  const said = await f.next("realtimeInput")
  assert.equal(said.event.realtimeInput.text, "Someone else in the room said: the legend of StarCraft", "another voice's words come first as labelled text, never as sound the model could take for the person's")
  const heard = [await f.next("realtimeInput"), await f.next("realtimeInput")].map(message => Buffer.from(message.event.realtimeInput.audio.data, "base64"))
  assert.deepEqual(heard.map(chunk => [chunk.byteLength, chunk[0]]), [[32_000, 9], [4000, 9]], "the person's words are the turn's own sound, in bounded pieces")
  const end = await f.next("realtimeInput")
  assert.ok(end.event.realtimeInput.activityEnd, "and closes")
  // The owner is speaking, known early: the activity opens at once, which stops the model; the turn then closes it.
  session.interrupt!()
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityStart, "an interruption opens the activity early")
  session.interrupt!()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(!f.messages.some(message => message.event.realtimeInput?.activityStart), "opened once")
  f.finish("Yes, I hear you")
  const generation = await reply
  assert.deepEqual(generation.items, [{ kind: "text", text: "Yes, I hear you" }])
  await session.spoken!("Wait, one more thing", "owner", new Uint8Array(2000).fill(5))
  const more = session.generate(context([input("speech-1", "the legend of StarCraft"), input("speech-2", "Are you there?"), input("speech-3", "Wait, one more thing")]))
  const replayed = await f.next("realtimeInput")
  assert.equal(Buffer.from(replayed.event.realtimeInput.audio.data, "base64")[0], 5, "the turn replays the words, opening no second activity")
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityEnd)
  f.finish("Go on")
  assert.deepEqual((await more).items, [{ kind: "text", text: "Go on" }])
  assert.ok(!f.messages.some(message => "clientContent" in message.event && JSON.stringify(message.event).includes("Are you there")), "heard words never come back as a text turn")
  const again = await session.generate(context([input("speech-1", "the legend of StarCraft"), input("speech-2", "Are you there?"), input("speech-3", "Wait, one more thing")]))
  assert.equal(again.finishReason, "yield", "the same words in view name no second turn")
  f.send({ serverContent: { inputTranscription: { text: "¿Qué es el número de cuenta?", finished: true } } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(f.inputs, ["the legend of StarCraft", "Are you there?", "Wait, one more thing"], "the provider's own transcript of the room is no witness under manual turns")
  // Words the machine writes are a turn of their own, opened and closed around them.
  const sent = session.generate(context([input("speech-1", "the legend of StarCraft"), input("speech-2", "Are you there?"), input("speech-3", "Wait, one more thing"), { role: "user", event: "sha256:parent", content: [{ kind: "text", text: "The parent says: the meeting moved to Friday" }] }]))
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityStart)
  assert.match(JSON.stringify((await f.next("realtimeInput")).event.realtimeInput), /meeting moved to Friday/)
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityEnd)
  f.finish("Noted, Friday it is")
  assert.deepEqual((await sent).items, [{ kind: "text", text: "Noted, Friday it is" }])
})

test("a compaction moves the record's window under a live session without a reconnect: the provider's own window stands", { timeout: 7000 }, async t => {
  const f = await fixture(t, context())
  const session = await f.opening
  await f.next("setup")
  const first = session.generate(context([input("sha256:a1", "First words")]))
  await f.next("realtimeInput")
  f.finish("First reply")
  const reply1 = await first
  const spoken1 = { role: "assistant" as const, address: "sha256:r1", content: [{ kind: "text" as const, text: "First reply" }], ...(reply1.continuation === undefined ? {} : { continuation: { ...reply1.continuation, address: "sha256:c1" } }) }
  const second = session.generate(context([input("sha256:a1", "First words"), spoken1, input("sha256:a2", "Second words")]))
  await f.next("realtimeInput")
  f.finish("Second reply")
  const reply2 = await second
  const spoken2 = { role: "assistant" as const, address: "sha256:r2", content: [{ kind: "text" as const, text: "Second reply" }], ...(reply2.continuation === undefined ? {} : { continuation: { ...reply2.continuation, address: "sha256:c2" } }) }
  const setups = f.messages.filter(message => "setup" in message.event).length
  // The machine folded the first exchange into a summary: the window's prefix is another, the program the same.
  const moved = context([{ role: "user", source: "machine", content: [{ kind: "text", text: "Frozen history summary: first words and their reply" }] }, input("sha256:a2", "Second words"), spoken2, input("sha256:a3", "Third words")])
  const third = session.generate(moved)
  const request = await f.next("realtimeInput")
  assert.match(JSON.stringify(request.event.realtimeInput), /Third words/)
  assert.equal(f.messages.filter(message => "setup" in message.event).length, setups, "no second setup: the connection stands")
  assert.ok(!f.messages.some(message => JSON.stringify(message.event).includes("Frozen history summary")), "the summary is the record's, not a turn re-sent to the provider")
  f.finish("Third reply")
  assert.deepEqual((await third).items, [{ kind: "text", text: "Third reply" }])
})

for (const reason of ["hangup", "provider-failure"]) test(`Gemini preserves the last received usage on ${reason} without a turnComplete`, { timeout: 7000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  await f.next("clientContent")
  f.send({ usageMetadata: { promptTokenCount: 10, responseTokenCount: 2 } })
  // An ordered content event witnesses that the worker delivered the preceding metadata.
  f.send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQACAA==" } }] } } })
  await until(() => f.events.some(event => event.kind === "audio"))
  assert.equal(f.events.filter(event => event.kind === "usage").length, 0)
  if (reason === "hangup") {
    session.close()
    await until(() => f.events.some(event => event.kind === "end"))
  } else {
    // A provider-side loss is recovered, not ended: the usage is flushed and a new connection carries on.
    f.peers.at(-1)!.close(1011, "fixture")
    await until(() => f.peers.length === 2 && f.messages.some(message => "setup" in message.event))
    assert.equal(f.events.filter(event => event.kind === "end").length, 0)
    session.close()
    await until(() => f.events.some(event => event.kind === "end"))
  }
  const usage = f.events.filter(event => event.kind === "usage")
  assert.equal(usage.length, 1)
  assert.deepEqual(usage[0]!.total, { input: 10, output: 2 })
  assert.equal(f.events.filter(event => event.kind === "end").length, 1)
})

for (const argument of ["{}", JSON.stringify({ conversation: { messages: [{ role: "user", text: "Remember the earlier decision" }] } })]) test("opening an invocation seeds its setup history without triggering speech or tools", { timeout: 7000 }, async t => {
  const c: Context = { ...context([{ role: "user", content: [{ kind: "text", text: "Execute this invocation using your instructions." }] }]),
    argument: { address: "sha256:" + "a".repeat(64), text: argument, notice: "Argument" } }
  const f = await fixture(t, c)
  const session = await f.opening
  const seeded = await f.next("clientContent")
  assert.match(JSON.stringify(seeded.event), /Execute this invocation/)
  assert.deepEqual(await session.generate(c), { items: [], finishReason: "yield" })
  assert.ok(!f.messages.some(message => "realtimeInput" in message.event))
  const spoken = session.generate({ ...c, messages: [...c.messages, input("actual-input", "Find news")] })
  const request = await f.next("realtimeInput")
  assert.match(JSON.stringify(request.event), /Find news/)
  assert.doesNotMatch(JSON.stringify(request.event), /Execute this invocation/)
  f.finish("Looking up news")
  assert.deepEqual((await spoken).items, [{ kind: "text", text: "Looking up news" }])
})

test("ongoing speech outlives the idle timeout while explicit walls and idle stalls stay bounded", { timeout: 10000 }, async t => {
  const c = context([input("hello", "Read a detailed report")])
  const f = await fixture(t, c, { timeoutMs: 1500 })
  const session = await f.opening
  const response = session.generate(c)
  await f.next("realtimeInput")
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setTimeout(resolve, 350))
    f.send({ serverContent: { outputTranscription: { text: "More. " } } })
  }
  f.finish("Done")
  assert.match(JSON.stringify((await response).items), /More.*Done/)
  const next = session.generate(context([...c.messages, input("next", "Continue")]), undefined, { generationWallMs: 500 })
  const rejected = assert.rejects(next, /caller wall/)
  const timer = setInterval(() => f.send({ serverContent: { outputTranscription: { text: "Continuing. " } } }), 100)
  try { await rejected } finally { clearInterval(timer) }
})

test("buffered PCM outlives the idle timeout until native playback completes", { timeout: 7000 }, async t => {
  const c = context([input("report", "Read the report")])
  const f = await fixture(t, c, { timeoutMs: 1500 })
  const session = await f.opening
  let settled = false
  const response = session.generate(c).finally(() => { settled = true })
  await f.next("realtimeInput")
  f.send({ serverContent: {
    modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.alloc(96_000).toString("base64") } }] },
    outputTranscription: { text: "The report" }, generationComplete: true,
  } })
  await new Promise(resolve => setTimeout(resolve, 2100))
  assert.equal(settled, false)
  f.send({ serverContent: { turnComplete: true }, usageMetadata: { promptTokenCount: 10, responseTokenCount: 50 } })
  assert.deepEqual((await response).items, [{ kind: "text", text: "The report" }])
  assert.equal(f.events.filter(event => event.kind === "usage").length, 1)
})

test("interruption discards buffered playback time without extending a stalled admission", { timeout: 7000 }, async t => {
  const c = context([input("report", "Read the report")])
  const f = await fixture(t, c, { timeoutMs: 1500 })
  const session = await f.opening
  const rejected = assert.rejects(session.generate(c), /stalled/)
  await f.next("realtimeInput")
  f.send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.alloc(480_000).toString("base64") } }] } } })
  f.send({ serverContent: { interrupted: true } })
  await rejected
})

test("usage-only traffic cannot keep a stalled Gemini response alive", { timeout: 7000 }, async t => {
  const c = context([input("hello", "Find news")])
  const f = await fixture(t, c, { timeoutMs: 1500 })
  const session = await f.opening
  const rejected = assert.rejects(session.generate(c), /stalled/)
  await f.next("realtimeInput")
  const timer = setInterval(() => f.send({ usageMetadata: { promptTokenCount: 1, responseTokenCount: 0 } }), 200)
  try { await rejected } finally { clearInterval(timer) }
})

test("a completed silent Gemini turn releases generation and accepts the next input", { timeout: 7000 }, async t => {
  const c = context([input("first", "Hello")])
  const f = await fixture(t, c)
  const session = await f.opening
  const first = session.generate(c)
  await f.next("realtimeInput")
  f.send({ serverContent: { turnComplete: true }, usageMetadata: { promptTokenCount: 10, responseTokenCount: 0 } })
  const result = await first
  assert.equal(result.finishReason, "yield")
  assert.deepEqual(result.items, [])
  assert.deepEqual(result.usage, { input: 10, output: 0 })
  const second = session.generate(context([...c.messages, input("second", "Are you there?")]))
  const request = await f.next("realtimeInput")
  assert.match(JSON.stringify(request.event), /Are you there/)
  assert.doesNotMatch(JSON.stringify(request.event), /Hello/)
  f.finish("I am here")
  assert.deepEqual((await second).items, [{ kind: "text", text: "I am here" }])
})

test("Gemini normalizes separate native thoughts even when they exceed the spoken candidate", { timeout: 7000 }, async t => {
  const c = context([input("hello", "Say OK")])
  const f = await fixture(t, c)
  const session = await f.opening
  const generation = session.generate(c)
  await f.next("realtimeInput")
  f.send({ serverContent: { turnComplete: true }, usageMetadata: { promptTokenCount: 10, responseTokenCount: 2, thoughtsTokenCount: 30,
    totalTokenCount: 12, promptTokensDetails: [{ modality: "TEXT", tokenCount: 10 }], responseTokensDetails: [{ modality: "AUDIO", tokenCount: 2 }] } })
  assert.deepEqual((await generation).usage, { input: 10, output: 32, reasoning: 30 })
  const usage = f.events.find(event => event.kind === "usage")
  assert.ok(usage?.kind === "usage")
  assert.deepEqual(usage.output, { audio: 2, text: 30 })
})

test("official Gemini SDK generates speech through the shared Model contract", { timeout: 7000 }, async t => {
  const c = context([input("hello", "Hello")])
  const f = await fixture(t, c)
  const session = await f.opening
  const setup = await f.next("setup")
  assert.equal(setup.event.setup.model, "models/gemini-3.1-flash-live-preview")
  assert.deepEqual(setup.event.setup.contextWindowCompression, { slidingWindow: {} })
  const generation = session.generate(c)
  const request = await f.next("realtimeInput")
  assert.match(request.event.realtimeInput.text, /Hello/)
  assert.equal(setup.event.setup.historyConfig.initialHistoryInClientContent, true)
  f.finish("Hello back!")
  const result = await generation
  assert.equal(result.finishReason, "yield")
  assert.deepEqual(result.items, [{ kind: "text", text: "Hello back!" }])
  assert.ok(f.events.some(event => event.kind === "audio" && event.data.byteLength === 4))
  assert.ok(f.events.some(event => event.kind === "usage" && event.input.audio === 8 && event.output.audio === 4))
  session.input(Uint8Array.of(1, 0, 2, 0))
  const audio = await f.next("realtimeInput")
  assert.equal(audio.event.realtimeInput.audio.mimeType, "audio/pcm;rate=16000")
})

test("Gemini usage publishes one final snapshot per response with distinct occurrence identities", { timeout: 7000 }, async t => {
  const c = context([input("first", "Hello")])
  const f = await fixture(t, c)
  const session = await f.opening
  const first = session.generate(c)
  await f.next("realtimeInput")
  f.send({ usageMetadata: { promptTokenCount: 10, responseTokenCount: 2 } })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(f.events.filter(event => event.kind === "usage").length, 0)
  f.finish("Hello")
  await first
  const second = session.generate(context([...c.messages, input("second", "Again")]))
  await f.next("realtimeInput")
  f.finish("Hello")
  await second
  const usage = f.events.filter(event => event.kind === "usage")
  assert.equal(usage.length, 2)
  assert.deepEqual(usage[0]!.total, usage[1]!.total)
  assert.notEqual(usage[0]!.id, usage[1]!.id, "equal token counts are two distinct responses")
  assert.equal(usage[0]!.total.output, 6, "intermediate snapshots are replaced, never summed")
})

test("a transcript the record refuses is dropped, never a hangup: the session keeps listening and the next words land", { timeout: 7000 }, async t => {
  let refuse = true
  const accepted: string[] = []
  const f = await fixture(t, context(), { onInput: async text => { if (refuse) throw new Error("Berry is preparing to restart. Please try again shortly."); accepted.push(text); return `speech-${accepted.length}` } })
  const session = await f.opening
  await session.generate(context())
  f.send({ serverContent: { inputTranscription: { text: "Lost words", finished: true } } })
  await until(() => f.inputs.length === 1)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(f.events.some(event => event.kind === "end"), false, "a refused transcript never ends the call")
  refuse = false
  f.send({ serverContent: { inputTranscription: { text: "Kept words", finished: true } } })
  await until(() => accepted.length === 1)
  assert.deepEqual(accepted, ["Kept words"])
  const generation = session.generate(context([{ ...input("kept", "Kept words"), event: "speech-1" }]))
  f.finish("Answer")
  assert.equal((await generation).finishReason, "yield")
  assert.equal(f.events.some(event => event.kind === "end"), false)
})

test("automatic native speech is persisted once and never echoed back as a new user utterance", { timeout: 7000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  await session.generate(context())
  f.send({ serverContent: { inputTranscription: { text: "Question", finished: true } } })
  await until(() => f.inputs.length === 1)
  const first = { ...input("same-content", "Question"), event: "speech-1" }
  const generation = session.generate(context([first]))
  f.finish("Answer")
  assert.equal((await generation).finishReason, "yield")
  assert.equal(f.messages.some(message => message.event.realtimeInput?.text), false)
  assert.deepEqual(f.inputs, ["Question"])
  f.send({ serverContent: { inputTranscription: { text: "Question", finished: true } } })
  await until(() => f.inputs.length === 2)
  const messages = [first, { ...input("same-content", "Question"), event: "speech-2" }]
  const repeated = session.generate(context(messages))
  f.finish("Second answer")
  await repeated
  assert.deepEqual(f.inputs, ["Question", "Question"])
  assert.equal(f.messages.some(message => message.event.realtimeInput?.text), false)
  const typed = session.generate(context([...messages, { ...input("same-content", "Question"), event: "typed-input" }]))
  assert.match(JSON.stringify((await f.next("realtimeInput")).event), /Question/)
  f.finish("Answer to typed input")
  await typed
})

test("missing transcription-finished uses a structural boundary, never a silence timer", { timeout: 7000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  await session.generate(context())
  f.send({ serverContent: { inputTranscription: { text: "First " } } })
  f.send({ serverContent: { inputTranscription: { text: "second" } } })
  f.finish("Reply")
  await until(() => f.inputs.length === 1)
  const generation = await session.generate(context([input("speech-1", "First second")]))
  assert.deepEqual(f.inputs, ["First second"])
  assert.deepEqual(generation.items, [{ kind: "text", text: "Reply" }])
  assert.equal(f.messages.some(message => message.event.realtimeInput?.text), false)
})

test("function result retains the SDK's native id and calls remain Processor operands", { timeout: 7000 }, async t => {
  const tool = SEND_DEFINITION
  const initial = context([input("task", "Delegate this")], [tool])
  const f = await fixture(t, initial)
  const session = await f.opening
  const first = session.generate(initial)
  await f.next("realtimeInput")
  f.send({ toolCall: { functionCalls: [{ id: "native-id", name: "send", args: { to: "caller", value: JSON.stringify("task") } }] },
    usageMetadata: { promptTokenCount: 10, responseTokenCount: 2 } })
  const result = await first
  assert.equal(result.finishReason, "tool")
  assert.deepEqual(result.items, [{ kind: "call", tool: "send", arguments: { to: "caller", value: "task" } }])
  assert.equal(f.events.filter(event => event.kind === "usage").length, 0, "a tool batch is not the provider's final usage boundary")
  assert.ok(result.continuation)
  const messages: Context["messages"] = [...initial.messages,
    { role: "assistant", address: "request", content: [], calls: [{ id: "berry:0", tool: "send", args: { to: "caller", value: "task" } }], continuation: { ...result.continuation, address: "continuation" } },
    { role: "tool", call: "berry:0", address: "receipt", content: [{ kind: "text", text: "Delivered" }] },
  ]
  const second = session.generate(context(messages, [tool]))
  const response = await f.next("toolResponse")
  assert.equal(response.event.toolResponse.functionResponses[0].name, "send")
  assert.equal(response.event.toolResponse.functionResponses[0].id, "native-id")
  f.finish("Sent")
  assert.equal((await second).finishReason, "yield")
  const usage = f.events.filter(event => event.kind === "usage")
  assert.equal(usage.length, 1)
  assert.equal(usage[0]!.total.output, 6)
  assert.equal(f.peers.length, 1)
})

test("tool-table changes and compaction replace the native session with the exact current window", { timeout: 9000 }, async t => {
  const firstContext = context([input("old", "Old input")])
  const f = await fixture(t, firstContext)
  const session = await f.opening
  const first = session.generate(firstContext)
  await f.next("realtimeInput")
  f.finish("Old answer")
  await first
  await f.next("setup")
  const nextContext = context([input("new", "Compacted input")], [{ name: "send", description: "send", parameters: { type: "object" } }])
  const next = session.generate(nextContext)
  const setup = await f.next("setup")
  assert.equal(setup.event.setup.tools[0].functionDeclarations[0].name, "send")
  const request = await f.next("realtimeInput")
  assert.match(JSON.stringify(request.event), /Compacted input/)
  assert.doesNotMatch(JSON.stringify(request.event), /Old input/)
  f.finish("New answer")
  await next
  assert.equal(f.peers.length, 2)
  assert.ok(f.events.some(event => event.kind === "cut"))
})

test("a Processor-refused call cannot leave Gemini waiting for an unadmitted tool receipt", { timeout: 9000 }, async t => {
  const initial = context([input("task", "Delegate this")], [SEND_DEFINITION])
  const f = await fixture(t, initial)
  const session = await f.opening
  const first = session.generate(initial)
  await f.next("realtimeInput")
  f.send({ toolCall: { functionCalls: [{ id: "refused", name: "send", args: { to: "missing", value: "Task" } }] } })
  assert.equal((await first).finishReason, "tool")
  await f.next("setup")
  const next = session.generate(context([...initial.messages, { role: "user", source: "machine", content: [{ kind: "text", text: "The invocation was rejected: invalid recipient. Retry with caller." }] }], [SEND_DEFINITION]))
  await f.next("setup")
  assert.match(JSON.stringify((await f.next("realtimeInput")).event), /invalid recipient/)
  assert.equal(f.messages.some(message => message.event.toolResponse), false)
  f.finish("Please repeat the task")
  await next
  assert.equal(f.peers.length, 2)
})

test("a queued microphone tool call reaches Processor before admission is checked", { timeout: 7000 }, async t => {
  const initial = context([], [SEND_DEFINITION])
  const f = await fixture(t, initial)
  const session = await f.opening
  await session.generate(initial)
  f.send({ serverContent: { inputTranscription: { text: "Find news", finished: true } },
    toolCall: { functionCalls: [{ name: "send", id: "queued", args: { to: "caller", value: "Find news" } }] } })
  await until(() => f.inputs.length === 1)
  const result = await session.generate(context([input("speech-1", "Find news")], [SEND_DEFINITION]))
  assert.deepEqual(result.items, [{ kind: "call", tool: "send", arguments: { to: "caller", value: "Find news" } }])
  assert.equal(f.peers.length, 1)
})

test("interrupted output cannot execute calls; planned shutdown waits for a resumable checkpoint", { timeout: 7000 }, async t => {
  const initial = context([input("hi", "Hi")])
  const f = await fixture(t, initial)
  const session = await f.opening
  const generating = session.generate(initial)
  await f.next("realtimeInput")
  f.send({ serverContent: { interrupted: true }, toolCall: { functionCalls: [{ id: "discard", name: "send", args: {} }] } })
  assert.deepEqual((await generating).items, [])
  f.send({ goAway: { timeLeft: "10s" } })
  f.send({ sessionResumptionUpdate: { resumable: false } })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(f.peers.length, 1)
  f.send({ sessionResumptionUpdate: { resumable: true, newHandle: "checkpoint-after-turn" } })
  await until(() => f.peers.length === 2)
  await until(() => f.messages.some(message => message.event.setup?.sessionResumption?.handle === "checkpoint-after-turn"))
  assert.equal(f.events.some(event => event.kind === "end"), false)
  assert.equal(f.messages.filter(message => message.event.clientContent).length, 1, "renewal does not replay conversation or tool calls")
})

test("SDK close status survives as a public code without forwarding vendor diagnostics", { timeout: 7000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  // A policy close is the provider's final word on this session; no reconnection can answer it.
  f.peers[0]!.close(1008, "Policy violation with private context")
  await until(() => f.events.some(event => event.kind === "end"))
  const event = f.events.find(event => event.kind === "end")!
  assert.equal(event.error?.message, "gemini_ws_1008")
  await assert.rejects(session.generate(context()), /gemini_ws_1008/)
  assert.equal(f.peers.length, 1, "a final refusal is not retried")
})

test("a lost provider connection is retried and the next generation speaks on the new connection", { timeout: 9000 }, async t => {
  const c = context([input("hello", "Find news")])
  const f = await fixture(t, c, { timeoutMs: 1500 })
  const session = await f.opening
  const first = session.generate(c)
  await f.next("realtimeInput")
  f.peers[0]!.close(1011, "Internal error")
  await assert.rejects(first, /gemini_ws_1011/, "the turn in flight fails once")
  assert.ok(f.events.some(event => event.kind === "cut"), "its sound is cut for the listener")
  await until(() => f.peers.length === 2)
  assert.equal(f.events.filter(event => event.kind === "end").length, 0, "the session is not ended by the loss")
  f.messages.length = 0
  const again = session.generate(context([...c.messages, input("again", "Any news?")]))
  await f.next("realtimeInput")
  f.finish("Here is the news")
  assert.deepEqual((await again).items, [{ kind: "text", text: "Here is the news" }])
  session.close()
})

test("a stalled response fails its generation while the session comes back for the next one", { timeout: 9000 }, async t => {
  const c = context([input("hello", "Find news")])
  const f = await fixture(t, c, { timeoutMs: 800 })
  const session = await f.opening
  await assert.rejects(session.generate(c), /stalled/)
  assert.equal(f.events.filter(event => event.kind === "end").length, 0)
  await until(() => f.peers.length === 2)
  f.messages.length = 0
  const again = session.generate(context([...c.messages, input("again", "Still there?")]))
  await f.next("realtimeInput")
  f.finish("Still here")
  assert.deepEqual((await again).items, [{ kind: "text", text: "Still here" }])
  session.close()
})

test("sound faster than realtime is dropped and never hangs up", { timeout: 7000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  for (let n = 0; n < 8; n++) session.input(new Uint8Array(32_000))
  assert.equal(f.events.filter(event => event.kind === "end").length, 0)
  assert.ok((session as unknown as { dropped: number }).dropped > 0, "the burst beyond one second of allowance is dropped")
  session.close()
})

test("SDK setup hang is bounded and its worker-owned socket is released", { timeout: 7000 }, async t => {
  const f = await fixture(t, context(), { setup: false, timeoutMs: 1500 })
  await assert.rejects(f.opening, /setup timed out/)
  await until(() => f.peers.every(peer => peer.readyState === peer.CLOSED))
  assert.equal(f.events.filter(event => event.kind === "end").length, 1)
})

test("abort cancels only its generation: the session reconnects and the next generation proceeds", { timeout: 7000 }, async t => {
  const initial = context([input("hi", "Hi")])
  const f = await fixture(t, initial)
  const session = await f.opening
  const controller = new AbortController()
  const generating = session.generate(initial, controller.signal)
  const rejected = assert.rejects(generating, /generation cancelled/)
  await f.next("realtimeInput")
  controller.abort()
  await rejected
  assert.equal(f.events.filter(event => event.kind === "end").length, 0, "a cancelled run is not a hangup")
  await until(() => f.peers.length === 2)
  f.messages.length = 0
  const again = session.generate(context([...initial.messages, input("more", "Go on")]))
  await f.next("realtimeInput")
  f.finish("Going on")
  assert.deepEqual((await again).items, [{ kind: "text", text: "Going on" }])
  session.close()
  assert.equal(f.events.filter(event => event.kind === "end").length, 1)
})

test("generationComplete keeps the admission open until turnComplete delivers usage", { timeout: 7000 }, async t => {
  const initial = context([input("hi", "Hi")])
  const f = await fixture(t, initial)
  const session = await f.opening
  let settled = false
  const generating = session.generate(initial).then(result => { settled = true; return result })
  await f.next("realtimeInput")
  f.send({ serverContent: { outputTranscription: { text: "Hello" }, generationComplete: true } })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(settled, false)
  f.send({ serverContent: { turnComplete: true }, usageMetadata: { promptTokenCount: 40, responseTokenCount: 12 } })
  assert.deepEqual((await generating).usage, { input: 40, output: 12 })
})

test("missing native call identity fails before any call becomes executable", { timeout: 7000 }, async t => {
  const initial = context([input("hi", "Hi")])
  const f = await fixture(t, initial)
  const session = await f.opening
  const generating = session.generate(initial)
  const rejected = assert.rejects(generating, /function call identity/)
  await f.next("realtimeInput")
  f.send({ toolCall: { functionCalls: [{ name: "send", args: {} }] } })
  await rejected
})

test("ephemeral execution gauges neither trigger a voice response nor force a reconnect", { timeout: 7000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  const gauge = (text: string): Context["messages"][number] => ({ role: "user", source: "machine", observation: true, address: text, content: [{ kind: "text", text }] })
  assert.equal((await session.generate(context([gauge("first gauge")]))).finishReason, "yield")
  assert.equal((await session.generate(context([gauge("second gauge")]))).finishReason, "yield")
  assert.equal(f.peers.length, 1)
  assert.equal(f.messages.some(message => message.event.realtimeInput?.text), false)
})

test("a live child uses Processor send, yields without polling and hangs up without aborting parent work", { timeout: 12000 }, async t => {
  const memory = volatileMemory()
  const descriptor = (name: string, tools: readonly Address[]) => {
    const system = memory.append(new TextEncoder().encode(name), [])
    const edges = edgeSet([system, ...tools])
    return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
  }
  const send = toolDefinitionAddress(memory, SEND_DEFINITION)
  const voice = descriptor("voice", [send])
  const root = descriptor("root", [voice, send])
  let machine!: Machine
  let voiceFrame!: Address
  let rootTurns = 0
  let voiceTurns = 0
  let parentSignal: AbortSignal | undefined
  let finishWork!: (value: Awaited<ReturnType<ScriptedModel["generate"]>>) => void
  const work = new Promise<Awaited<ReturnType<ScriptedModel["generate"]>>>(resolve => { finishWork = resolve })
  const f = await fixture(t, context(), { onInput: async text => {
    const delivered = (await machine.inputTo(voiceFrame, [{ kind: "text", text }]))
    const event = readEvent(memory, delivered)
    assert.equal(event.kind, "input")
    assert.ok(event.contentAddress)
    return reference(delivered)
  } })
  const live = await f.opening
  const runAbort = new AbortController()
  t.after(() => { runAbort.abort(); finishWork(ScriptedModel.say("Test cleanup")) })
  machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000,
    tools: [new MessageTool(async (...args) => (await machine.send(...args)))], model: (target, registers) => {
      if (target.equals(voice)) {
        voiceFrame = registers.frame!
        return { generate: (c, signal) => {
          if (voiceTurns++ === 0) signal?.addEventListener("abort", () => live.close(), { once: true })
          return live.generate(c, signal)
        } }
      }
      return { generate: async (_context, signal) => {
        if (++rootTurns === 1) return ScriptedModel.call("voice", {})
        if (rootTurns === 2) return { items: [], finishReason: "stop" }
        parentSignal = signal
        return work
      } }
    } })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const running = machine.run(30, runAbort.signal)
  void running.catch(() => undefined)
  t.after(async () => { runAbort.abort(); await running.catch(() => undefined) })
  // Empty setup parks without synthesizing a human utterance or polling.
  await until(() => voiceFrame !== undefined && rootTurns === 2 && machine.trace().events.some(({ event }) => event.kind === "output" && event.awaitInput === true))
  const before = voiceTurns
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(voiceTurns, before)
  f.send({ serverContent: { inputTranscription: { text: "Please analyze this", finished: true } } })
  await until(() => voiceTurns > before)
  f.send({ toolCall: { functionCalls: [{ id: "native-send", name: "send", args: { to: "caller", value: JSON.stringify("Analyze this after the call if necessary") } }] } })
  await f.next("toolResponse")
  f.finish("The work has started")
  await until(() => parentSignal !== undefined && machine.trace().events.some(({ event }) => event.kind === "output" && event.awaitInput === true && event.items.some(item => item.kind === "text" && item.text === "The work has started")))
  assert.equal(await machine.finish(voiceFrame, appendContent(memory, [{ kind: "text", text: "Call ended" }])), true)
  assert.equal(parentSignal?.aborted, false)
  finishWork(ScriptedModel.say("Work completed after hangup"))
  await running
  assert.equal(f.events.filter(event => event.kind === "end").length, 1)
  assert.ok(machine.trace().events.some(({ event }) => event.kind === "input" && event.source === "machine"))
})

test("an interruption that cuts the last answer's playout leaves the turn that follows whole", { timeout: 7000 }, async t => {
  const f = await fixture(t, context(), { turns: "manual" })
  const session = await f.opening
  await f.next("setup")
  await session.spoken!("What time is it?", "owner", new Uint8Array(2000).fill(3))
  const first = session.generate(context([input("speech-1", "What time is it?")]))
  for (const key of ["activityStart", "audio", "activityEnd"]) assert.ok(key in (await f.next("realtimeInput")).event.realtimeInput)
  f.finish("Half past three")
  assert.deepEqual((await first).items, [{ kind: "text", text: "Half past three" }])
  // The answer is still playing when the owner speaks: the activity opens early and the provider reports the cut.
  session.interrupt!()
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityStart)
  f.send({ serverContent: { interrupted: true } })
  await until(() => f.events.some(event => event.kind === "cut"))
  await session.spoken!("And the date?", "owner", new Uint8Array(2000).fill(4))
  const second = session.generate(context([input("speech-1", "What time is it?"), input("speech-2", "And the date?")]))
  assert.ok("audio" in (await f.next("realtimeInput")).event.realtimeInput, "the turn replays the words into the activity already open")
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityEnd)
  f.finish("The eighteenth")
  assert.deepEqual((await second).items, [{ kind: "text", text: "The eighteenth" }], "the cut belonged to the last answer, not to this turn")
})

test("a tool's answer written alone takes no turn: the words that woke the session keep theirs for the next generation", { timeout: 7000 }, async t => {
  const tool = SEND_DEFINITION
  const initial = context([input("task", "Delegate this")], [tool])
  const f = await fixture(t, initial, { turns: "manual" })
  const session = await f.opening
  await f.next("setup")
  const first = session.generate(initial)
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityStart)
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityEnd)
  f.send({ toolCall: { functionCalls: [{ id: "native-id", name: "send", args: { to: "caller", value: JSON.stringify("task") } }] }, usageMetadata: { promptTokenCount: 10, responseTokenCount: 2 } })
  const result = await first
  assert.equal(result.finishReason, "tool")
  // The owner speaks while the tool runs; its answer comes back with those words in view.
  await session.spoken!("Actually, send it tomorrow", "owner", new Uint8Array(2000).fill(6))
  const messages: Context["messages"] = [...initial.messages,
    { role: "assistant", address: "request", content: [], calls: [{ id: "berry:0", tool: "send", args: { to: "caller", value: "task" } }], continuation: { ...result.continuation!, address: "continuation" } },
    { role: "tool", call: "berry:0", address: "receipt", content: [{ kind: "text", text: "Delivered" }] },
    input("speech-1", "Actually, send it tomorrow"),
  ]
  const second = session.generate(context(messages, [tool]))
  assert.equal((await f.next("toolResponse")).event.toolResponse.functionResponses[0].id, "native-id")
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(!f.messages.some(message => message.event.realtimeInput?.activityStart), "the tool's answer opens no turn of its own")
  f.finish("Sent")
  assert.equal((await second).finishReason, "yield")
  const third = session.generate(context(messages, [tool]))
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityStart, "the words still unanswered take the next turn")
  assert.equal(Buffer.from((await f.next("realtimeInput")).event.realtimeInput.audio.data, "base64")[0], 6)
  assert.ok((await f.next("realtimeInput")).event.realtimeInput.activityEnd)
  f.finish("Tomorrow, then")
  assert.deepEqual((await third).items, [{ kind: "text", text: "Tomorrow, then" }])
})

test("manual turns keep the connection with a breath of silence when nothing has been said to the provider for long, outside any turn", { timeout: 7000 }, async t => {
  const f = await fixture(t, context(), { turns: "manual", keepaliveMs: 60 })
  const session = await f.opening
  await f.next("setup")
  const breath = await f.next("realtimeInput")
  const data = Buffer.from(breath.event.realtimeInput.audio.data, "base64")
  assert.equal(data.byteLength, 3200, "a tenth of a second")
  assert.ok(data.every(byte => byte === 0), "of silence")
  assert.ok(!f.messages.some(message => message.event.realtimeInput?.activityStart), "in no activity")
  // A pending answer is the provider's to give: the session says nothing meanwhile.
  await session.spoken!("Still there?", "owner", new Uint8Array(2000).fill(2))
  const reply = session.generate(context([input("speech-1", "Still there?")]))
  for (const key of ["activityStart", "audio", "activityEnd"]) assert.ok(key in (await f.next("realtimeInput")).event.realtimeInput)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.ok(!f.messages.some(message => message.event.realtimeInput?.audio), "no breath while the answer is pending")
  f.finish("Still here")
  assert.deepEqual((await reply).items, [{ kind: "text", text: "Still here" }])
  await f.next("realtimeInput")
  session.close()
  // Automatic turns stream the room's sound themselves and need no breath.
  const automatic = await fixture(t, context(), { keepaliveMs: 60 })
  await automatic.opening
  await automatic.next("setup")
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.ok(!automatic.messages.some(message => message.event.realtimeInput?.audio))
})
