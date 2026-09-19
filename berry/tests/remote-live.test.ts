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
