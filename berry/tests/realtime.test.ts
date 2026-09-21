import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { once } from "node:events"
import { createServer } from "node:https"
import { getCACertificates, setDefaultCACertificates } from "node:tls"
import { WebSocketServer, type WebSocket } from "ws"
import type { Context, LiveEvent, LiveOptions, LiveSession } from "../model.ts"
import { LiveFault } from "../model.ts"
import { cert, key } from "./fixtures/realtime-tls.ts"
import { ModelCatalog, ModelFactory } from "./fixtures/live-models.ts"
import { realtimeGeneration } from "../adapters/models/openai/realtime-context.ts"

type Event = { type: string; [key: string]: any }
// Trust only the local fixture CA in this isolated test process; verification
// remains enabled in the SDK, including hostname verification.
setDefaultCACertificates([...getCACertificates("default"), cert])
const context = (messages: Context["messages"] = [], tools: Context["tools"] = []): Context => ({
  request: "fixture", system: "Keep spoken answers short.", messages, tools, addresses: [],
})
const user = (address: string, text: string) => ({ role: "user" as const, address, content: [{ kind: "text" as const, text }] })
const catalog = (endpoint: string) => ModelCatalog.fromText(`
providers: { p: { protocol: openai, auth_env: KEY, base_url: ${endpoint} } }
models:
  voice: { provider: p, wire: gpt-realtime, class: live, max_output: 100, modalities: { input: [text, audio, image], output: [text, audio] } }
  chat: { provider: p, wire: chat, max_output: 100 }
`)
const factory = (endpoint: string, timeoutMs = 2000, maxRequestBytes = 65536) => new ModelFactory({ catalog: catalog(endpoint), authority: () => ({ environment: { KEY: "fixture-key" } }),
  maxAttempts: 1, maxRequestBytes, timeoutMs, fetch: globalThis.fetch })

async function fixture(t: TestContext, options: Partial<LiveOptions> & { timeoutMs?: number; setup?: boolean; maxRequestBytes?: number } = {}) {
  const https = createServer({ key, cert })
  const server = new WebSocketServer({ server: https })
  https.listen(0, "127.0.0.1")
  await once(https, "listening")
  const address = https.address()
  assert.ok(address && typeof address !== "string")
  const inbox: Event[] = []
  const waiters: (() => void)[] = []
  const output: LiveEvent[] = []
  const inputs: string[] = []
  let socket!: WebSocket
  let authorization: string | undefined
  let session: LiveSession | undefined
  server.on("connection", (peer, request) => {
    socket = peer
    authorization = request.headers.authorization
    peer.on("message", data => {
      const event = JSON.parse(data.toString()) as Event
      inbox.push(event)
      if (event.type === "session.update" && options.setup !== false) peer.send(JSON.stringify({ type: "session.updated", session: event.session }))
      for (const wake of waiters.splice(0)) wake()
    })
  })
  t.after(async () => {
    session?.close()
    for (const peer of server.clients) peer.terminate()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await new Promise<void>((resolve, reject) => https.close(error => error ? reject(error) : resolve()))
  })
  const opening = factory(`https://127.0.0.1:${address.port}/v1`, options.timeoutMs, options.maxRequestBytes).openLive("voice", {
    context: context(),
    onInput: options.onInput ?? (text => { inputs.push(text); return `input-${inputs.length}` }),
    onEvent: event => { output.push(event); options.onEvent?.(event) },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    maxDurationMs: options.maxDurationMs ?? 10_000,
  }).then(value => { session = value; return value })
  const next = async (type: string): Promise<Event> => {
    for (;;) {
      const index = inbox.findIndex(event => event.type === type)
      if (index >= 0) return inbox.splice(index, 1)[0]!
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { waiters.splice(waiters.indexOf(wake), 1); reject(new Error(`Missing client event ${type}`)) }, 2000)
        const wake = () => { clearTimeout(timer); resolve() }
        waiters.push(wake)
      })
    }
  }
  const send = (event: Event) => socket.send(JSON.stringify(event))
  const begin = async () => {
    const event = await next("response.create")
    const id = `response-${event.response.metadata.berry_turn}`
    send({ type: "response.created", response: { id, metadata: event.response.metadata } })
    return { id, request: event.response }
  }
  const done = (id: string, output: unknown[] = [], status = "completed") => send({ type: "response.done", response: { id, status, output,
    usage: { input_tokens: 30, output_tokens: 10, input_token_details: { text_tokens: 10, audio_tokens: 20, cached_tokens: 5, cached_tokens_details: { audio_tokens: 5 } }, output_token_details: { text_tokens: 2, audio_tokens: 8 } } } })
  const transcript = (id: string, text: string) => send({ type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript: text,
    usage: { type: "tokens", input_tokens: 5, output_tokens: 2, input_token_details: { audio_tokens: 5 } } })
  return { opening, next, send, begin, done, transcript, inputs, output, inbox, authorization: () => authorization, socket: () => socket }
}
const speech = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_audio", transcript: text }] })
const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 2000
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error("Fixture condition timed out")
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test("a transcript the record refuses is dropped, never a hangup: the Realtime session keeps listening", { timeout: 7000 }, async t => {
  let refuse = true
  const accepted: string[] = []
  const events: LiveEvent[] = []
  const f = await fixture(t, { onEvent: event => { events.push(event) }, onInput: async text => { if (refuse) throw new Error("Berry is preparing to restart. Please try again shortly."); accepted.push(text); return `input-${accepted.length}` } })
  const session = await f.opening
  await f.next("session.update")
  f.send({ type: "input_audio_buffer.committed", item_id: "mic-1" })
  f.transcript("mic-1", "Lost words")
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(events.some(event => event.kind === "end"), false, "a refused transcript never ends the call")
  refuse = false
  f.send({ type: "input_audio_buffer.committed", item_id: "mic-2" })
  f.transcript("mic-2", "Kept words")
  await until(() => accepted.length === 1)
  assert.deepEqual(accepted, ["Kept words"])
  session.close()
})

test("catalog separates live interaction from audio modality and ordinary model selection", () => {
  const held = catalog("http://127.0.0.1")
  assert.deepEqual(held.names(), ["chat"])
  assert.deepEqual(held.names("live"), ["voice"])
  assert.throws(() => factory("http://127.0.0.1").create("voice"), /live session/)
  assert.throws(() => factory("http://127.0.0.1").openLive("chat", { context: context(), onInput: () => "x", onEvent: () => {} }), /does not support live/)
})

test("SDK connection stays open across yields; audio and billing retain their modalities", { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  assert.equal(f.authorization(), "Bearer fixture-key")
  const setup = await f.next("session.update")
  assert.equal(setup.session.audio.input.turn_detection.create_response, false)
  assert.equal(setup.session.audio.input.turn_detection.interrupt_response, false)
  assert.equal(setup.session.truncation, "disabled")
  session.input(Uint8Array.of(1, 0, 2, 0))
  assert.equal((await f.next("input_audio_buffer.append")).audio, "AQACAA==")
  assert.throws(() => session.input(Uint8Array.of(1)), /PCM16/)
  f.send({ type: "input_audio_buffer.committed", item_id: "mic-1" })
  f.transcript("mic-1", "Hello")
  await until(() => f.inputs.length === 1)
  assert.equal(f.inbox.some(event => event.type === "response.create"), false, "input alone never admits a generation")
  const generating = session.generate(context([user("input-1", "Hello")]))
  const turn = await f.begin()
  assert.equal(turn.request.conversation, "none")
  assert.deepEqual(turn.request.input, [{ type: "item_reference", id: "mic-1" }])
  f.send({ type: "response.output_audio.delta", response_id: turn.id, item_id: "spoken-1", delta: "AQACAA==" })
  f.done(turn.id, [speech("Hi!")])
  const result = await generating
  assert.equal(result.finishReason, "yield")
  assert.deepEqual(result.items, [{ kind: "text", text: "Hi!" }])
  assert.ok(f.output.some(event => event.kind === "audio" && event.data.byteLength === 4))
  assert.ok(f.output.some(event => event.kind === "usage" && event.source === "response" && event.cached.audio === 5 && event.output.audio === 8))
  assert.ok(f.output.some(event => event.kind === "usage" && event.source === "response" && event.id === turn.id))
  assert.ok(f.output.some(event => event.kind === "usage" && event.source === "transcription" && event.id === "mic-1"))
  const again = session.generate(context())
  assert.equal((await f.next("conversation.item.delete")).item_id, "mic-1", "removed context releases native microphone storage")
  const second = await f.begin()
  assert.deepEqual(second.request.input, [])
  f.done(second.id)
  await again
  assert.equal(f.output.some(event => event.kind === "end"), false)
})

test("native tool IDs round-trip through ordinary Generation and dynamic Context tools", { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  const tool = { name: "send", description: "Send a message", parameters: { type: "object" } }
  const first = session.generate(context([], [tool]))
  const turn = await f.begin()
  assert.equal(turn.request.tools[0].name, "send")
  f.done(turn.id, [{ type: "function_call", call_id: "native-id", name: "send", arguments: '{"to":"caller","value":"task"}', status: "completed" }])
  const generated = await first
  assert.equal(generated.finishReason, "tool")
  assert.ok(generated.continuation)
  const messages: Context["messages"] = [
    { role: "assistant", content: [], calls: [{ id: "berry-request:0", tool: "send", args: { to: "caller", value: "task" } }], continuation: { ...generated.continuation, address: "saved-continuation" } },
    { role: "tool", call: "berry-request:0", address: "result", content: [{ kind: "text", text: "Delivered" }] },
  ]
  const second = session.generate(context(messages))
  const resumed = await f.begin()
  assert.deepEqual(resumed.request.tools, [], "a tool absent from the current window is no longer offered")
  assert.equal(resumed.request.input[0].call_id, "native-id")
  assert.equal(resumed.request.input[1].call_id, "native-id")
  f.done(resumed.id, [speech("I sent it.")])
  assert.equal((await second).finishReason, "yield")
})

test("settled speech follows commit order even when transcription finishes in reverse order", { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  f.send({ type: "input_audio_buffer.committed", item_id: "a" })
  f.send({ type: "input_audio_buffer.committed", item_id: "b" })
  f.transcript("b", "Yes")
  f.transcript("a", "Yes")
  f.transcript("a", "Duplicate")
  await until(() => f.inputs.length === 2)
  assert.deepEqual(f.inputs, ["Yes", "Yes"])
  const messages = ["input-1", "input-2"].map(event => ({ ...user("same-content", "Yes"), event }))
  const response = session.generate(context(messages))
  const turn = await f.begin()
  assert.deepEqual(turn.request.input, [{ type: "item_reference", id: "a" }, { type: "item_reference", id: "b" }])
  f.done(turn.id)
  await response
  const next = session.generate(context(messages.slice(1)))
  assert.equal((await f.next("conversation.item.delete")).item_id, "a")
  const remaining = await f.begin()
  assert.deepEqual(remaining.request.input, [{ type: "item_reference", id: "b" }])
  f.done(remaining.id)
  await next
})

test("interruption cancels one response, discards its calls and keeps the session usable", { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  const generating = session.generate(context())
  const turn = await f.begin()
  f.send({ type: "input_audio_buffer.speech_started" })
  assert.equal((await f.next("response.cancel")).response_id, turn.id)
  f.send({ type: "response.output_audio.delta", response_id: turn.id, item_id: "late", delta: "AQACAA==" })
  f.done(turn.id, [{ type: "function_call", call_id: "cancelled", name: "send", arguments: "{}" }])
  assert.deepEqual((await generating).items, [])
  assert.equal(f.output.filter(event => event.kind === "cut").length, 1)
  assert.equal(f.output.some(event => event.kind === "audio"), false)
  const next = session.generate(context())
  const resumed = await f.begin()
  f.done(resumed.id)
  assert.equal((await next).finishReason, "yield")
})

test("interruption before response.created cancels the exact eventual response", { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  const generating = session.generate(context())
  const request = await f.next("response.create")
  f.send({ type: "input_audio_buffer.speech_started" })
  f.send({ type: "response.created", response: { id: "late-created", metadata: request.response.metadata } })
  assert.equal((await f.next("response.cancel")).response_id, "late-created")
  f.done("late-created", [], "cancelled")
  assert.equal((await generating).finishReason, "yield")
})

test("a dropped socket fails the admitted response once without reconnect or replay", { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const session = await f.opening
  const generating = session.generate(context())
  const rejected = assert.rejects(generating, /connection closed/)
  await f.begin()
  f.socket().terminate()
  await rejected
  session.close()
  assert.equal(f.output.filter(event => event.kind === "end").length, 1)
  await assert.rejects(session.generate(context()), /connection closed/)
})

test("setup, generation and total session lifetime have explicit terminal bounds", { timeout: 5000 }, async t => {
  const setup = await fixture(t, { setup: false, timeoutMs: 50 })
  await assert.rejects(setup.opening, /setup timed out/)
  const response = await fixture(t, { timeoutMs: 100 })
  const session = await response.opening
  await assert.rejects(session.generate(context()), /response timed out/)
  const life = await fixture(t, { maxDurationMs: 150 })
  const live = await life.opening
  await until(() => life.output.some(event => event.kind === "end"))
  assert.throws(() => live.input(new Uint8Array(4)), /duration exhausted/)
})

test("observer failure and abort release a pending generation and the socket", { timeout: 5000 }, async t => {
  const f = await fixture(t, { onEvent: event => { if (event.kind === "audio") throw new Error("Playback disconnected") } })
  const session = await f.opening
  const generating = session.generate(context())
  const rejected = assert.rejects(generating, /Playback disconnected/)
  const turn = await f.begin()
  f.send({ type: "response.output_audio.delta", response_id: turn.id, item_id: "audio", delta: "AQACAA==" })
  await rejected
  const other = await fixture(t)
  const live = await other.opening
  const controller = new AbortController()
  const held = live.generate(context(), controller.signal)
  const cancelled = assert.rejects(held, /generation cancelled/)
  controller.abort()
  await cancelled
})

test("oversized context is rejected before send and overlapping admission cannot duplicate a response", { timeout: 5000 }, async t => {
  const f = await fixture(t, { maxRequestBytes: 1024 })
  const session = await f.opening
  await assert.rejects(session.generate(context([user("long", "a".repeat(2048))])), error => error instanceof LiveFault && error.code === "model_request_too_large")
  const generating = session.generate(context())
  await assert.rejects(session.generate(context()), /already has an admitted/)
  const turn = await f.begin()
  f.done(turn.id)
  await generating
})

test("cancelled, incomplete and malformed native calls cannot become executable operands", () => {
  const call = { type: "function_call" as const, call_id: "id", name: "send", arguments: "{}" }
  const cancelled = realtimeGeneration({ status: "cancelled", output: [call] }, false)
  assert.deepEqual(cancelled.items, [])
  assert.equal(realtimeGeneration({ status: "incomplete", output: [call] }, false).finishReason, "limit")
  assert.throws(() => realtimeGeneration({ status: "completed", output: [{ ...call, arguments: "{" }] }, false))
  assert.throws(() => realtimeGeneration({ status: "completed", output: [call, call] }, false), /Invalid realtime/)
})
