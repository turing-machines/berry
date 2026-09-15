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
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/api/inference`, async close() {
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
    native.onEvent({ kind: "end", error: new LiveFault("gemini_ws_1011", { cause: new Error("private vendor detail") }) })
    const error = await outcome
    assert.ok(error instanceof LiveFault)
    assert.equal(error.code, "gemini_ws_1011")
    assert.equal(error.cause, undefined)
    client.close()
  } finally { await host.close() }
})

test("cancelled remote generation closes its owner without redial", { timeout: 10_000 }, async () => {
  let signal!: AbortSignal
  const host = await endpoint(async (_operation, _model, options) => {
    signal = options.signal!
    return { rate: { input: 16000, output: 24000 }, input() {}, close() {}, generate: () => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("closed")), { once: true })) }
  })
  try {
    const client = await RemoteLiveSession.open(host.url, "fixture", "voice", { context, onInput: () => "", onEvent: () => {} })
    const stop = new AbortController()
    const pending = client.generate(context, stop.signal)
    stop.abort()
    await assert.rejects(pending, /cancelled/)
    for (let i = 0; !signal.aborted && i < 50; i++) await delay(10)
    assert.equal(signal.aborted, true)
  } finally { await host.close() }
})
