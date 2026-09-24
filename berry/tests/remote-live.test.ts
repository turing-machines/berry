import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { WebSocketServer } from "ws"
import { setTimeout as delay } from "node:timers/promises"
import { encodeLive, decodeLive } from "../adapters/models/remote/live-codec.ts"
import { RemoteLiveSession } from "../adapters/models/remote/live-session.ts"
import { LiveSessionSocket, type LiveOpener } from "../adapters/models/remote/live-socket.ts"
import type { Context, LiveOptions, LiveSession } from "../model.ts"
import { LiveFault } from "../model.ts"

const context: Context = { request: "test", system: "voice", messages: [], tools: [], addresses: [] }
async function endpoint(open: LiveOpener) {
  const server = createServer()
  const wss = new WebSocketServer({ server, maxPayload: 8 * 1024 * 1024 })
  const sockets = new Set<LiveSessionSocket>()
  wss.on("connection", (wire, request) => {
    assert.equal(request.url, "/api/inference/live")
    assert.equal(request.headers.authorization, "Bearer fixture")
    const socket = new LiveSessionSocket(wire, open)
    sockets.add(socket)
    wire.once("close", () => sockets.delete(socket))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/api/inference`, sockets, async close() {
    for (const socket of sockets) socket.close()
    wss.close()
    await new Promise<void>(resolve => server.close(() => resolve()))
  } }
}

test("live wire preserves bytes and arbitrary marker-shaped tool arguments", () => {
  const value = { content: new Uint8Array([0, 127, 255]), tool: { data: ["bytes", "YWJj"], __proto__: null, nested: { x: null } } }
  const copy = decodeLive(encodeLive(value)) as typeof value
  assert.deepEqual(copy.content, value.content)
  assert.deepEqual(copy.tool.data, value.tool.data)
  assert.equal(copy.tool.nested.x, null)
  assert.throws(() => decodeLive('["object",[["a",1],["a",2]]]'), /property/)
  assert.throws(() => decodeLive('["bytes","invalid!"]'), /container/)
})

test("remote Model owns one session, correlates repeated speech occurrences and returns ordinary tool generations", { timeout: 10_000 }, async () => {
  let options!: LiveOptions
  let input!: Uint8Array
  let expected!: string
  let closed = 0
  let opens = 0
  const host = await endpoint(async (_operation, model, supplied) => {
    assert.equal(model, "voice")
    opens++
    options = supplied
    return { rate: { input: 16000, output: 24000 }, input: data => { input = data }, close: () => { closed++ },
      generate: async received => {
        assert.equal(received.messages[0]?.event, expected)
        return { finishReason: "tool", items: [{ kind: "call", tool: "send", arguments: { text: "work", marker: ["bytes", "YWJj"] } }], continuation: { mediaType: "application/json", data: new Uint8Array([10, 20]) } }
      } } satisfies LiveSession
  })
  let client: LiveSession | undefined
  const occurrences: string[] = []
  try {
    client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: text => { assert.equal(text, "same words"); const id = `sha256:event${occurrences.length}`; occurrences.push(id); return id }, onEvent: () => {} })
    const first = await options.onInput("same words")
    expected = await options.onInput("same words")
    assert.notEqual(first, expected)
    for (let i = 0; occurrences.length < 2 && i < 50; i++) await delay(10)
    assert.equal(occurrences.length, 2)
    client.input(new Uint8Array([1, 0, 2, 0]))
    const result = await client.generate({ ...context, messages: [{ role: "user", event: occurrences[1]!, content: [{ kind: "text", text: "same words" }] }] })
    assert.equal(result.finishReason, "tool")
    assert.deepEqual(result.continuation?.data, new Uint8Array([10, 20]))
    assert.deepEqual(input, new Uint8Array([1, 0, 2, 0]))
    assert.equal(opens, 1)
  } finally { client?.close(); await host.close() }
  assert.equal(closed, 1)
})

test("remote live failures retain reviewed codes while private causes stay at the owner", { timeout: 10_000 }, async () => {
  let native!: LiveOptions
  let ended!: (error: Error | undefined) => void
  const outcome = new Promise<Error | undefined>(resolve => { ended = resolve })
  const host = await endpoint(async (_operation, _model, options) => {
    native = options
    return { rate: { input: 16000, output: 24000 }, input() {}, close() {}, generate: async () => ({ items: [], finishReason: "yield" }) }
  })
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: event => { if (event.kind === "end") ended(event.error) } })
    native.onEvent({ kind: "end", error: new LiveFault("gemini_ws_1008", { cause: new Error("private vendor detail") }) })
    const error = await outcome
    assert.ok(error instanceof LiveFault)
    assert.equal(error.code, "gemini_ws_1008")
    assert.equal(error.cause, undefined)
    client.close()
  } finally { await host.close() }
})

test("a Cloud that cannot be reached ends the dial with a reviewed code, never a private failure", { timeout: 10_000 }, async () => {
  await assert.rejects(RemoteLiveSession.open("http://127.0.0.1:1", "fixture", "voice", { context, onInput: () => "", onEvent: () => {} }),
    (error: Error) => error instanceof LiveFault && error.code === "live_unreachable")
})

test("a transcript the record refuses is dropped on the remote wire, never a hangup", { timeout: 10_000 }, async () => {
  let options!: LiveOptions
  let closed = 0
  const host = await endpoint(async (_operation, _model, supplied) => { options = supplied; return { rate: { input: 16000, output: 24000 }, input() {}, close() { closed++ }, generate: async () => ({ items: [], finishReason: "yield" }) } })
  const events: string[] = []
  const accepted: string[] = []
  let refuse = true
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onEvent: event => { events.push(event.kind) },
      onInput: async text => { if (refuse) throw new Error("Berry is preparing to restart. Please try again shortly."); accepted.push(text); return `sha256:${"e".repeat(64)}` } })
    await options.onInput("Lost words")
    await delay(50)
    assert.ok(!events.includes("end"), "a refused transcript never ends the call")
    refuse = false
    await options.onInput("Kept words")
    for (let i = 0; accepted.length < 1 && i < 50; i++) await delay(10)
    assert.deepEqual(accepted, ["Kept words"])
    assert.equal((await client.generate(context)).finishReason, "yield")
    assert.equal(closed, 0)
    client.close()
  } finally { await host.close() }
})

test("a passage and a caption cross the remote wire as they are", { timeout: 10_000 }, async () => {
  let options!: LiveOptions
  const host = await endpoint(async (_operation, _model, supplied) => { options = supplied; return { rate: { input: 16000, output: 24000 }, input() {}, close() {}, generate: async () => ({ items: [], finishReason: "yield" }) } })
  const heard: [string, boolean][] = []
  const captions: string[] = []
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context,
      onEvent: event => { if (event.kind === "caption") captions.push(`${event.side}:${event.text}`) },
      onInput: (text, passage) => { heard.push([text, passage?.passage === true]); return `sha256:${String(heard.length).repeat(64).slice(0, 64)}` } })
    await options.onInput("The cast goes on.", { passage: true })
    await options.onInput("What happened?")
    options.onEvent({ kind: "caption", side: "said", text: "They took" })
    for (let i = 0; (heard.length < 2 || captions.length < 1) && i < 50; i++) await delay(10)
    assert.deepEqual(heard, [["The cast goes on.", true], ["What happened?", false]])
    assert.deepEqual(captions, ["said:They took"])
    client.close()
  } finally { await host.close() }
})

test("a cancelled remote generation fails only itself: the session stays and the next generation answers", { timeout: 10_000 }, async () => {
  let closed = 0, generations = 0
  const host = await endpoint(async (_operation, _model) => ({ rate: { input: 16000, output: 24000 }, input() {}, close() { closed++ },
    generate: (_context, signal) => ++generations === 1
      ? new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }))
      : Promise.resolve({ items: [], finishReason: "yield" }) }))
  const events: string[] = []
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: event => { events.push(event.kind) } })
    const stop = new AbortController()
    const pending = client.generate(context, stop.signal)
    stop.abort()
    await assert.rejects(pending, /cancelled/)
    const answer = await client.generate(context)
    assert.equal(answer.finishReason, "yield")
    assert.equal(generations, 2)
    assert.equal(closed, 0, "cancelling a generation never hangs up")
    assert.ok(!events.includes("end"))
    client.close()
    for (let i = 0; closed < 1 && i < 50; i++) await delay(10)
    assert.equal(closed, 1)
  } finally { await host.close() }
})

test("a generation the provider fails is its caller's outcome while the remote session stays up", { timeout: 10_000 }, async () => {
  let closed = 0, generations = 0
  const host = await endpoint(async () => ({ rate: { input: 16000, output: 24000 }, input() {}, close() { closed++ },
    generate: async () => { if (++generations === 1) throw new Error("private provider detail"); return { items: [], finishReason: "yield" } } }))
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: () => {} })
    await assert.rejects(client.generate(context), (error: Error) => error instanceof LiveFault && error.code === "live_generation_failed")
    assert.equal((await client.generate(context)).finishReason, "yield")
    assert.equal(closed, 0)
    client.close()
  } finally { await host.close() }
})

test("a dropped live wire is redialed with a fresh paid operation and the call continues without an end", { timeout: 15_000 }, async () => {
  const operations: string[] = []
  let closed = 0
  const host = await endpoint(async operation => { operations.push(operation); return { rate: { input: 16000, output: 24000 }, input() {}, close() { closed++ },
    generate: async () => ({ items: [{ kind: "text", text: `answer ${operations.length}` }], finishReason: "yield" }) } })
  const events: string[] = []
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: event => { events.push(event.kind) } })
    assert.equal((await client.generate(context)).items[0]?.kind, "text")
    for (const socket of host.sockets) socket.close("live_connection_lost")
    for (let i = 0; closed < 1 && i < 100; i++) await delay(10)
    assert.equal(closed, 1, "the remote side released the first operation")
    const answer = await client.generate(context)
    assert.equal(answer.items[0]?.kind === "text" ? answer.items[0].text : undefined, "answer 2")
    assert.equal(operations.length, 2)
    assert.notEqual(operations[0], operations[1], "a redial is a fresh operation, never a replay of a paid one")
    assert.deepEqual(events.filter(kind => kind !== "usage"), ["trace", "cut"], "the listener hears a cut, never an end, and the log says the wire was redialed")
    client.close()
  } finally { await host.close() }
})

test("a provider that admits every redial and fails at once is redialed on a growing backoff, never at the pace of its answers", { timeout: 15_000 }, async () => {
  const opened: number[] = []
  const host = await endpoint(async (_operation, _model, options) => {
    opened.push(performance.now())
    // The session fails right after the handshake answered, as a provider that cannot serve this context does.
    setTimeout(() => options.onEvent({ kind: "end", error: new LiveFault("live_provider_failed") }), 20)
    return { rate: { input: 16000, output: 24000 }, input() {}, close() {}, generate: async () => ({ items: [], finishReason: "yield" }) }
  })
  let client: LiveSession | undefined
  try {
    client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: () => {} })
    await delay(1_600)
    // Waits of 250, 500 and 1000 ms after each loss: at most four dials in 1.6 s. A recovery that a handshake reset
    // redialed every 250 ms plus a handshake, six or more times.
    assert.ok(opened.length >= 2, "the lost wire is redialed")
    assert.ok(opened.length <= 4, `redials back off across answers that fail at once: ${opened.length} dials in 1.6 s`)
  } finally { client?.close(); await host.close() }
})

test("a refusal the account cannot outlive ends the remote session with its reviewed code", { timeout: 10_000 }, async () => {
  const host = await endpoint(async () => ({ rate: { input: 16000, output: 24000 }, input() {}, close() {}, generate: async () => ({ items: [], finishReason: "yield" }) }))
  let ended!: (error: Error | undefined) => void
  const outcome = new Promise<Error | undefined>(resolve => { ended = resolve })
  try {
    await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: event => { if (event.kind === "end") ended(event.error) } })
    for (const socket of host.sockets) socket.close("live_access_ended")
    const error = await outcome
    assert.ok(error instanceof LiveFault)
    assert.equal(error.code, "live_access_ended")
  } finally { await host.close() }
})

test("a burst of sound after a client's stall never ends the call: the backlog is admitted, a flood beyond the bucket is dropped and said in the trace", { timeout: 15_000 }, async () => {
  let heard = 0
  const host = await endpoint(async () => ({ rate: { input: 16000, output: 24000 }, input: data => { heard += data.length }, close() {}, generate: async () => ({ items: [], finishReason: "yield" }) }))
  const traces: string[] = []
  let ended: Error | undefined, finished = false
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "",
      onEvent: event => { if (event.kind === "trace") traces.push(`${event.event}:${JSON.stringify(event.data)}`); if (event.kind === "end") { finished = true; ended = event.error } } })
    const frame = new Uint8Array(640)
    // Three seconds of sound at once, as a loop that stalled sends it: more than two seconds within one, which ended a call before.
    for (let n = 0; n < 150; n++) client.input(frame)
    await delay(200)
    assert.equal(finished, false, "the backlog of a stalled client is the same sound late, never a reason to hang up")
    assert.equal(heard, 150 * 640, "and it is heard whole")
    // A flood beyond the bucket: twenty seconds of sound at once.
    for (let n = 0; n < 1000; n++) client.input(frame)
    await delay(300)
    assert.equal(finished, false, `a flood is dropped, never a hangup: ${ended?.message ?? ""}`)
    assert.ok(heard < 1150 * 640, "sound beyond the bucket is dropped")
    assert.ok(heard >= 150 * 640 + 300 * 640, "while what the bucket holds is heard")
    assert.ok(traces.some(trace => trace.startsWith("audio_dropped:")), "and the trace says sound was dropped")
    assert.equal((await client.generate(context)).finishReason, "yield", "the session goes on")
    client.close()
  } finally { await host.close() }
})

test("a context past the live road's bound rides with its oldest files by address, never refused as too large", { timeout: 10_000 }, async () => {
  // Phone 2026-09-23T08:37Z: a call's line took in a task's return with its files, the next open passed 8 MiB, the
  // Cloud refused it as too large, and the call ended mid-sentence.
  let received: Context | undefined
  const host = await endpoint(async () => ({ rate: { input: 16000, output: 24000 }, input() {}, close() {},
    generate: async (sent: Context) => { received = sent; return { items: [], finishReason: "yield" } } }))
  const file = (address: string): Context["messages"][number] => ({ role: "user", content: [{ kind: "data", address, data: new Uint8Array(5 * 1024 * 1024), mediaType: "application/pdf", name: "report.pdf" }] })
  const heavy: Context = { ...context, messages: [file("a".repeat(64)), file("b".repeat(64)), { role: "user", content: [{ kind: "text", text: "Send it" }] }] }
  let ended: Error | undefined, finished = false
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: event => { if (event.kind === "end") { finished = true; ended = event.error } } })
    assert.equal((await client.generate(heavy)).finishReason, "yield", "the generation is served")
    assert.equal(finished, false, `the call goes on: ${ended?.message ?? ""}`)
    const parts = received!.messages.flatMap(message => message.content)
    assert.equal(parts.filter(part => part.kind === "data").length, 1, "the newest file rides whole")
    assert.ok(parts.some(part => part.kind === "text" && part.text.includes(`sha256:${"a".repeat(64)}: not carried on the call`)), "the oldest rides by its address")
    client.close()
  } finally { await host.close() }
})
