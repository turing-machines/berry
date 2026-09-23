import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { WebSocket } from "ws"
import type { AccessPolicy } from "../public.ts"
import { LiveFault } from "../model.ts"
import { BerryServer, Composition, FileSystem, ModelCatalog } from "./fixtures/live-models.ts"
import type { VoiceCallHost, VoiceCallOptions } from "../world/voice-call.ts"
import type { RecordingHost, RecordingOptions } from "../world/recording.ts"
import type { AudioRates, MediaPeerOptions, MediaPeers } from "../world/media.ts"
import { parseJson } from "../utils/parse-json.cjs"

const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse })
  return { promise, resolve, reject }
}
const until = async (predicate: () => boolean) => {
  const deadline = Date.now() + 3000
  while (!predicate()) { if (Date.now() > deadline) throw new Error("call observation timed out"); await new Promise(resolve => setTimeout(resolve, 5)) }
}
const catalog = ModelCatalog.fromText(`providers:
  fixture: { protocol: openai, auth_env: UNUSED }
models:
  fixture: { provider: fixture, wire: fixture, max_output: 128 }
`)

async function fixture(t: TestContext, access?: AccessPolicy, offered = true, starting?: Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "berry-call-wire-")), workspace = join(root, "workspace")
  const ready = deferred<void>(), modelReady = deferred<AudioRates>()
  let events: MediaPeerOptions | undefined, options: VoiceCallOptions | RecordingOptions | undefined
  let creates = 0, starts = 0, stops = 0, releases = 0, cuts = 0
  const output: Uint8Array[] = [], input: Uint8Array[] = [], signals: unknown[] = [], rates: AudioRates[] = [], drains: boolean[] = []
  const media: MediaPeers = { iceServers: [], create: value => {
    creates++; events = value
    return { ready: ready.promise, configure: value => { rates.push(value) },
      signal: async value => { signals.push(value) }, write: data => { output.push(data) }, cut: () => { cuts++ },
      close: async drain => { releases++; drains.push(drain ?? false) },
      stats: () => ({ frames: output.length, late: 0 }),
    }
  } }
  let recordings = 0
  const calls: VoiceCallHost = { liveModelNames: offered ? ["voice"] : [], startCall: async value => {
    starts++; options = value
    await starting
    return { sessid: "fixture-sessid", ready: modelReady.promise,
      input: pcm => { input.push(pcm) }, close: async () => { stops++; options?.onEvent({ kind: "end" }); return true },
    }
  } }
  let refusal: Error | undefined
  const recorder: RecordingHost = { startRecording: async value => {
    if (refusal) throw refusal
    recordings++; options = value
    return { id: "sha256:recording", ready: modelReady.promise,
      input: pcm => { input.push(pcm) }, close: async () => { stops++; options?.onEvent({ kind: "end" }); return true },
    }
  } }
  const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"]
  const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: workspace, BERRY_MODEL: "fixture", LOG: "off", ...(systemRoot ? { SystemRoot: systemRoot } : {}) }, catalog,
    models: { create: () => ({ generate: async () => ({ items: [{ kind: "text", text: "done" }], finishReason: "stop" }) }) },
    files: new FileSystem({ root: workspace, create: true }), computer: { spawn: async () => { throw new Error("not used") }, reset: async () => {} },
    media,
  })
  await runtime.ready
  const server = new BerryServer({ runtime, calls, ...(offered ? { recordings: recorder } : {}), ...(access === undefined ? {} : { access }) })
  const wires: WebSocket[] = []
  t.after(async () => { for (const wire of wires) wire.terminate(); await server.close(); await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const connect = async (path = "/voice") => {
    const wire = new WebSocket(base.replace("http", "ws") + path)
    wires.push(wire)
    const messages: Record<string, unknown>[] = []
    wire.on("message", bytes => { messages.push(parseJson(bytes.toString()) as Record<string, unknown>) })
    await once(wire, "open")
    await until(() => messages.length > 0)
    return { wire, messages, send: (value: unknown) => wire.send(JSON.stringify(value)) }
  }
  return { base, connect, ready, modelReady, runtime, server, output, input, signals, rates, drains,
    get events() { return events! }, get options() { return options as VoiceCallOptions },
    get counts() { return { creates, starts, stops, releases, cuts } }, get recordings() { return recordings }, refuse: (error: Error) => { refusal = error },
  }
}

test("call wire admits inference after media, forwards rates/audio/cuts, and retires once", { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect()
  assert.deepEqual(c.messages[0], { type: "available", models: ["voice"], iceServers: [] })
  c.send({ type: "start", model: "voice" })
  c.send({ type: "signal", signal: { type: "offer", sdp: "fixture" } })
  await until(() => f.signals.length === 1)
  assert.equal(f.counts.starts, 0)
  f.events.onAudio(new Uint8Array([1, 2]), "microphone")
  assert.equal(f.input.length, 0)
  f.ready.resolve()
  await until(() => f.counts.starts === 1)
  f.options.onEvent({ kind: "audio", item: "early", data: new Uint8Array([3, 4]) })
  assert.equal(f.output.length, 0)
  f.modelReady.resolve({ input: 16000, output: 24000 })
  await until(() => c.messages.some(message => message["type"] === "ready"))
  assert.deepEqual(f.rates, [{ input: 16000, output: 24000 }])
  assert.deepEqual(f.output, [new Uint8Array([3, 4])])
  f.events.onAudio(new Uint8Array([5, 6]), "microphone")
  assert.deepEqual(f.input, [new Uint8Array([5, 6])])
  f.options.onEvent({ kind: "cut" })
  f.options.onEvent({ kind: "caption", side: "heard", text: "What is on" })
  await until(() => c.messages.some(message => message["type"] === "caption"))
  assert.deepEqual(c.messages.find(message => message["type"] === "caption"), { type: "caption", side: "heard", text: "What is on" })
  const closed = once(c.wire, "close")
  c.send({ type: "hangup" })
  await closed
  assert.deepEqual(f.counts, { creates: 1, starts: 1, stops: 1, releases: 1, cuts: 1 })
  f.options.onEvent({ kind: "audio", item: "late", data: new Uint8Array([9, 9]) })
  assert.equal(f.output.length, 1)
  assert.deepEqual(f.drains, [false])
})

test("hangup during durable call launch awaits and closes the admitted call exactly once", { timeout: 10_000 }, async t => {
  const gate = deferred<void>()
  const f = await fixture(t, undefined, true, gate.promise), c = await f.connect()
  c.send({ type: "start", model: "voice" })
  f.ready.resolve()
  await until(() => f.counts.starts === 1)
  c.send({ type: "hangup" })
  await until(() => f.counts.releases === 1)
  assert.equal(f.counts.stops, 0)
  assert.equal(c.messages.some(message => message["type"] === "ended"), false)
  gate.resolve()
  await until(() => f.counts.stops === 1)
  await until(() => c.messages.some(message => message["type"] === "ended"))
  f.modelReady.resolve({ input: 16000, output: 24000 })
  assert.equal(f.counts.stops, 1)
  assert.equal(c.messages.some(message => message["type"] === "ready"), false)
})

for (const phase of ["media", "model"] as const) test(`disconnect during ${phase} setup fences late readiness`, { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect()
  c.send({ type: "start", model: "voice" })
  await until(() => f.counts.creates === 1)
  if (phase === "model") { f.ready.resolve(); await until(() => f.counts.starts === 1) }
  c.wire.terminate()
  await until(() => f.counts.releases === 1)
  f.ready.resolve()
  f.modelReady.resolve({ input: 24000, output: 24000 })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(f.counts.starts, phase === "model" ? 1 : 0)
  assert.equal(f.counts.stops, phase === "model" ? 1 : 0)
  assert.equal(f.rates.length, 0)
})

test("access revocation closes model and media under the same socket grant", { timeout: 10_000 }, async t => {
  const grant = new AbortController()
  let released = 0
  const f = await fixture(t, { authorize: () => ({ allowed: true, lifetime: grant.signal, release: () => { released++ } }) })
  const c = await f.connect()
  c.send({ type: "start", model: "voice" })
  f.ready.resolve(); f.modelReady.resolve({ input: 24000, output: 24000 })
  await until(() => c.messages.some(message => message["type"] === "ready"))
  grant.abort()
  await until(() => f.counts.releases === 1 && released === 1)
  assert.equal(f.counts.stops, 1)
})

test("reset releases media negotiation before replacing the machine generation", { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect()
  c.send({ type: "start", model: "voice" })
  await until(() => f.counts.creates === 1)
  const generation = f.runtime.generation
  const result = await fetch(f.base + "/reset", { method: "POST", body: JSON.stringify({ generation }) })
  assert.equal(result.status, 200)
  assert.notEqual(f.runtime.generation, generation)
  f.ready.resolve()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(f.counts.starts, 0)
  assert.equal(f.counts.releases, 1)
})

for (const scenario of ["denied", "unavailable"] as const) test(`call upgrade ${scenario} has no media or inference effects`, { timeout: 10_000 }, async t => {
  const f = await fixture(t, scenario === "denied" ? { authorize: () => ({ allowed: false, status: 401 }) } : undefined, scenario !== "unavailable")
  const wire = new WebSocket(f.base.replace("http", "ws") + "/voice")
  wire.on("error", () => {})
  const status = await new Promise<number>(resolve => wire.on("unexpected-response", (_, response) => {
    response.resume(); resolve(response.statusCode!); wire.terminate()
  }))
  assert.equal(status, scenario === "denied" ? 401 : 503)
  assert.equal(f.counts.creates, 0)
  assert.equal(f.counts.starts, 0)
})

test("repeated start closes its first negotiation without starting a model", { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect()
  const closed = once(c.wire, "close")
  c.send({ type: "start", model: "voice" })
  c.send({ type: "start", model: "voice" })
  await closed
  assert.equal(f.counts.creates, 1)
  assert.equal(f.counts.releases, 1)
  assert.equal(f.counts.starts, 0)
  assert.ok(c.messages.some(message => message["code"] === "invalid_call_message"))
})

test("provider completion requests bounded playout drain", { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect()
  c.send({ type: "start", model: "voice" })
  f.ready.resolve(); f.modelReady.resolve({ input: 16000, output: 24000 })
  await until(() => c.messages.some(message => message["type"] === "ready"))
  const closed = once(c.wire, "close")
  f.options.onEvent({ kind: "end" })
  await closed
  assert.deepEqual(f.drains, [true])
  assert.equal(f.counts.stops, 1)
})

test("host reset outside HTTP also retires negotiations which have no frame", { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect()
  c.send({ type: "start", model: "voice" })
  await until(() => f.counts.creates === 1)
  const oldLifetime = f.runtime.lifetime
  await f.runtime.reset()
  await until(() => f.counts.releases === 1)
  assert.equal(oldLifetime.aborted, true)
  assert.equal(f.runtime.lifetime.aborted, false)
  f.ready.resolve()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(f.counts.starts, 0)
})

test("a recording's socket is the same road on its own path: it offers nothing to choose, names its recording when ready, and the stop ends it", { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect("/record")
  assert.deepEqual(c.messages[0], { type: "available", iceServers: [] })
  c.send({ type: "start" })
  f.ready.resolve()
  await until(() => f.recordings === 1)
  assert.equal(f.counts.starts, 0)
  f.modelReady.resolve({ input: 16000, output: 16000 })
  await until(() => c.messages.some(message => message["type"] === "ready"))
  assert.deepEqual(c.messages.find(message => message["type"] === "ready"), { type: "ready", recording: "sha256:recording" })
  assert.deepEqual(f.rates, [{ input: 16000, output: 16000 }])
  f.events.onAudio(new Uint8Array([7, 8]), "microphone")
  assert.deepEqual(f.input, [new Uint8Array([7, 8])])
  const closed = once(c.wire, "close")
  c.send({ type: "hangup" })
  await closed
  assert.equal(f.counts.stops, 1)
  const again = await f.connect("/record")
  again.send({ type: "start", model: "voice" })
  await once(again.wire, "close")
  assert.equal(f.recordings, 1, "a recording start that names a model is no start")
  const cancelled = await f.connect("/record")
  cancelled.send({ type: "start", echo: "cancelled" })
  f.ready.resolve()
  await until(() => f.recordings === 2)
  assert.equal((f.options as unknown as { echoCancelled?: boolean }).echoCancelled, true, "a client whose microphone cancels the computer's sound says so, and the recording is told")
  const closedCancelled = once(cancelled.wire, "close")
  cancelled.send({ type: "hangup" })
  await closedCancelled
  const odd = await f.connect("/record")
  odd.send({ type: "start", echo: "maybe" })
  await once(odd.wire, "close")
  assert.equal(f.recordings, 2, "an echo word other than cancelled is no start")
  f.refuse(new LiveFault("speech_not_offered"))
  const told = await f.connect("/record")
  told.send({ type: "start" })
  f.ready.resolve()
  await until(() => told.messages.some(message => message["type"] === "ended"))
  assert.deepEqual(told.messages.find(message => message["type"] === "ended"), { type: "ended", code: "speech_not_offered" }, "a reviewed fault of the owner travels as its own code")
  const none = await fixture(t, undefined, false)
  const refused = new WebSocket(none.base.replace("http", "ws") + "/record")
  const [error] = await once(refused, "unexpected-response").catch(() => [undefined]) as [unknown]
  assert.ok(error !== undefined || refused.readyState !== refused.OPEN, "a machine that cannot transcribe offers no recording socket")
})

test("a call's start carries the client's languages as a hint: well-formed codes reach the host, anything else is left out and refuses nothing", { timeout: 10_000 }, async t => {
  const f = await fixture(t), c = await f.connect()
  c.send({ type: "start", model: "voice", languages: ["ru-RU", "en-US", "not a code!", 7, "ru-RU", "de", "fr-CA", "es-419"] })
  f.ready.resolve()
  await until(() => f.counts.starts === 1)
  assert.deepEqual(f.options.languages, ["ru-RU", "en-US", "de", "fr-CA"], "the codes that are well formed, each once, four at most")
  c.send({ type: "hangup" })
})
