import assert from "node:assert/strict"
import test from "node:test"
import { RemoteAcousticFeatures, RemoteOwnerVoice, RemoteTranscription, acousticObservation } from "../adapters/audio/remote.ts"
import { randomUUID } from "node:crypto"
import { Services } from "../composition/services.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"

const observation = { model: `sha256:${"a".repeat(64)}`, samples: 16_000, speech: [{ start: 0, end: 16_000 }], speakers: [{ start: 0, end: 16_000, vector: [1, 0] }] }

test("audio uses Cloud authority, bounded PCM and no fallback or redirect", async () => {
  let calls = 0
  const gateway = "https://cloud.example/api/inference"
  const catalog = ModelCatalog.fromText(JSON.stringify({ providers: { p: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: gateway } }, models: { m: { provider: "p", wire: "fixture", max_output: 128 } } }))
  const services = new Services({ default: { mode: "cloud", gateway, token: "account" } }, catalog, async (url, init) => {
    calls++
    assert.equal(String(url), `${gateway}/audio/features`)
    assert.equal(init?.redirect, "error")
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer account")
    assert.ok(new Headers(init?.headers).get("idempotency-key"))
    const body = JSON.parse(String(init?.body))
    assert.equal(Buffer.from(body.pcm16, "base64").length, 32_000)
    return new Response(null, { status: 503 })
  })
  await assert.rejects(services.audio!.extract(new Uint8Array(32_000)), /audio_http_503/)
  await assert.rejects(services.audio!.extract(new Uint8Array(480_002)), /invalid_audio_pcm/)
  await assert.rejects(services.audio!.extract(new Uint8Array(3)), /invalid_audio_pcm/)
  assert.equal(calls, 1)
  assert.throws(() => new RemoteAcousticFeatures(["https://user:secret@example.com"]), /invalid_audio_endpoint/)
})

test("acoustic observations retain source ranges and reject fabricated vector evidence", async () => {
  const provider = new RemoteAcousticFeatures(["http://localhost:8610/v1/features"], "worker", async () => Response.json(observation))
  assert.deepEqual(await provider.extract(new Uint8Array(32_000)), observation)
  for (const invalid of [
    { ...observation, samples: 20 },
    { ...observation, model: "unversioned" },
    { ...observation, speech: [{ start: 1, end: 16_000 }] },
    { ...observation, speakers: [{ start: 0, end: 16_001, vector: [1, 0] }] },
    { ...observation, speakers: [{ start: 0, end: 16_000, vector: [0, 0] }] },
    { ...observation, speakers: [{ start: 0, end: 16_000, vector: [NaN, 1] }] },
  ]) assert.throws(() => acousticObservation(invalid, 16_000), /invalid_audio_response/)
})

test("transcription and owner decisions use distinct Cloud routes; audio overrides cannot move account profiles", async () => {
  const gateway = "https://cloud.example/api/inference", calls: string[] = []
  const catalog = ModelCatalog.fromText(JSON.stringify({ providers: { p: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: gateway } }, models: { m: { provider: "p", wire: "fixture", max_output: 128 } } }))
  const fetch: typeof globalThis.fetch = async (url, options) => {
    calls.push(String(url))
    assert.equal(options?.redirect, "error")
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer account")
    return Response.json(String(url).endsWith("identify") ? { label: "unknown", revision: "none", reason: "not_enrolled" } : { model: observation.model, samples: 16000, text: "Hello." })
  }
  const access = { default: { mode: "cloud" as const, gateway, token: "account" } }
  const services = new Services(access, catalog, fetch)
  assert.equal((await services.transcription!.transcribe(new Uint8Array(32000))).text, "Hello.")
  assert.equal((await services.ownerVoice!.identify(new Uint8Array(32000))).label, "unknown")
  assert.deepEqual(calls, [`${gateway}/audio/transcribe`, `${gateway}/audio/identify`])
  const overridden = new Services({ ...access, audio: { mode: "self-host", endpoint: "http://localhost:8610/v1/features" } }, catalog, fetch)
  assert.equal(overridden.ownerVoice, undefined, "a feature worker does not gain profile authority")
  await overridden.transcription!.transcribe(new Uint8Array(32000))
  assert.equal(calls.at(-1), `${gateway}/audio/transcribe`)
})

test("ASR validates sample identity and text bounds; cancellation and worker failure never return empty success", async () => {
  const pcm = new Uint8Array(32000), good = { model: observation.model, samples: 16000, text: "Hello" }
  for (const value of [null, { ...good, samples: 0 }, { ...good, text: "x".repeat(65537) }, { ...good, text: 1 }, { ...good, model: "latest" }, { ...good, user: "owner" }]) {
    await assert.rejects(new RemoteTranscription(["http://localhost/v1/transcribe"], undefined, async () => Response.json(value)).transcribe(pcm), /invalid_transcription_response/)
  }
  const controller = new AbortController()
  const adapter = new RemoteTranscription(["http://localhost/v1/transcribe"], undefined, async (_, options) => {
    controller.abort()
    options!.signal!.throwIfAborted()
    return Response.json(good)
  })
  await assert.rejects(adapter.transcribe(pcm, controller.signal), { name: "AbortError" })
  await assert.rejects(new RemoteTranscription(["http://localhost/v1/transcribe"], undefined, async () => new Response(null, { status: 503 })).transcribe(pcm), /audio_http_503/)
})

test("a full pool is a turn to wait for: six utterances at once on a one-slot worker are all transcribed, one at a time; the caller's abort and a refusal of another kind still end the wait", async () => {
  const pcm = new Uint8Array(32000), good = { model: observation.model, samples: 16000, text: "Hello" }
  let busy = 0, most = 0, refused = 0
  const adapter = new RemoteTranscription(["http://localhost/v1/transcribe"], undefined, async () => {
    if (busy >= 1) { refused++; return Response.json({ error: "audio_at_capacity" }, { status: 503 }) }
    busy++; most = Math.max(most, busy)
    await new Promise(resolve => setTimeout(resolve, 20))
    busy--
    return Response.json(good)
  })
  const results = await Promise.all(Array.from({ length: 6 }, () => adapter.transcribe(pcm)))
  assert.deepEqual(results.map(result => result.text), Array(6).fill("Hello"))
  assert.equal(most, 1)
  assert.ok(refused < 12, "a waiter asks when a request ends, not in a spin")
  const full = new RemoteTranscription(["http://localhost/v1/transcribe"], undefined, async () => Response.json({ error: "audio_at_capacity" }, { status: 503 }))
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(full.transcribe(pcm, controller.signal), { name: "AbortError" })
  await assert.rejects(new RemoteTranscription(["http://localhost/v1/transcribe"], undefined, async () => Response.json({ error: "unauthorized" }, { status: 503 })).transcribe(pcm), /audio_http_503/)
})

test("a door over several instances spreads utterances by load, lets a full instance's work go to a free one, and leaves out an instance that does not answer", async () => {
  const pcm = new Uint8Array(32000), good = { model: observation.model, samples: 16000, text: "Hello" }
  const served = new Map<string, number>(), busy = new Map<string, number>()
  const adapter = new RemoteTranscription(["http://a/v1/transcribe", "http://b/v1/transcribe"], undefined, async url => {
    const host = new URL(String(url)).host
    if ((busy.get(host) ?? 0) >= 1) return Response.json({ error: "audio_at_capacity" }, { status: 503 })
    busy.set(host, 1)
    await new Promise(resolve => setTimeout(resolve, 20))
    busy.set(host, 0)
    served.set(host, (served.get(host) ?? 0) + 1)
    return Response.json(good)
  })
  assert.equal((await Promise.all(Array.from({ length: 6 }, () => adapter.transcribe(pcm)))).length, 6)
  assert.ok((served.get("a") ?? 0) >= 2 && (served.get("b") ?? 0) >= 2, `both instances served: ${JSON.stringify([...served])}`)
  let asked = 0
  const survivor = new RemoteTranscription(["http://down/v1/transcribe", "http://up/v1/transcribe"], undefined, async url => {
    if (new URL(String(url)).host === "down") { asked++; throw new TypeError("fetch failed") }
    return Response.json(good)
  })
  for (let n = 0; n < 4; n++) assert.equal((await survivor.transcribe(pcm)).text, "Hello")
  assert.equal(asked, 1, "an instance that did not answer is left out of the next choices")
})

test("owner evidence requires a profile revision, and a decided label the calibrated belief with the model and policy behind it", async () => {
  const good = { label: "owner", revision: randomUUID(), model: observation.model, policy: "b".repeat(64), probability: 0.93, similarity: 0.61, seconds: 3.2 }
  const { probability: _probability, ...unbelieved } = good
  for (const value of [{ ...good, revision: "none" }, { ...good, similarity: 2 }, { ...good, policy: "default" }, { ...good, model: "latest" }, { ...good, probability: 1.5 },
    unbelieved, { ...good, centroid: [1, 0] }, { ...good, reason: "guessed" }, { ...good, seconds: -1 }]) {
    await assert.rejects(new RemoteOwnerVoice(["http://localhost/identify"], undefined, async () => Response.json(value)).identify(new Uint8Array(32000)), /invalid_owner_voice_response/)
  }
  assert.deepEqual(await new RemoteOwnerVoice(["http://localhost/identify"], undefined, async () => Response.json(good)).identify(new Uint8Array(32000)), good)
  const unsure = { label: "unknown", revision: good.revision, model: good.model, policy: good.policy, probability: 0.45 }
  assert.deepEqual(await new RemoteOwnerVoice(["http://localhost/identify"], undefined, async () => Response.json(unsure)).identify(new Uint8Array(32000)), unsure, "an undecided label may still say its belief")
})

import { createServer } from "node:http"
import { WebSocketServer, type WebSocket as ServerWire } from "ws"
import { RemoteSpeechStreams, SpeechFault } from "../adapters/audio/remote-speech.ts"
import { LiveFault } from "../model.ts"
import type { SpeechEvent } from "../world/audio.ts"

/** A Cloud-shaped speech endpoint: bearer admission, one ready line, then whatever the script says. */
async function speechEndpoint(script: (wire: ServerWire, open: Record<string, unknown>) => void) {
  const server = createServer()
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1_048_576 })
  const received: Buffer[] = []
  server.on("upgrade", (request, socket, head) => {
    if (request.headers.authorization === "Bearer elsewhere") { socket.end("HTTP/1.1 404 Not Offered\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"); socket.destroy(); return }
    if (request.headers.authorization !== "Bearer account") { socket.write("HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n"); socket.destroy(); return }
    assert.equal(request.url, "/api/inference/audio/stream")
    sockets.handleUpgrade(request, socket, head, wire => {
      wire.once("message", (data, binary) => {
        assert.equal(binary, false)
        const open = JSON.parse(data.toString())
        assert.equal(open.type, "open")
        assert.match(open.operation, /^[a-f0-9-]{36}$/)
        wire.on("message", (data, binary) => { if (binary) received.push(Buffer.from(data as Buffer)) })
        script(wire, open)
      })
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const gateway = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/inference`
  return { gateway, received, close: () => new Promise<void>(resolve => { sockets.close(); server.close(() => resolve()) }) }
}
const ready = (wire: ServerWire, model = observation.model) => wire.send(JSON.stringify({ type: "ready", rate: 16_000, model }))
const collect = () => { const events: SpeechEvent[] = []; return { events, onEvent: (event: SpeechEvent) => { events.push(event) }, ended: () => new Promise<void>(resolve => { const tick = () => events.at(-1)?.kind === "end" ? resolve() : setTimeout(tick, 5); tick() }) } }

test("a speech stream carries sound in order and settles every utterance before its end", async t => {
  const endpoint = await speechEndpoint((wire, open) => {
    assert.equal(open.owner, true)
    assert.equal(open.maxDurationMs, 60_000)
    ready(wire)
    wire.on("message", (data, binary) => {
      if (binary || JSON.parse(data.toString()).type !== "close") return
      wire.send(JSON.stringify({ type: "utterance", sequence: 0, start: 1_600, end: 48_000, text: "Hello.", model: observation.model, owner: { label: "unknown", revision: "none", reason: "not_enrolled" } }))
      wire.send(JSON.stringify({ type: "dropped", sequence: 1, start: 50_000, end: 90_000, reason: "transcription_failed" }))
      wire.send(JSON.stringify({ type: "utterance", sequence: 2, start: 90_000, end: 96_000, text: "Yes", model: observation.model }))
      wire.send(JSON.stringify({ type: "ended" }))
      wire.close()
    })
  })
  t.after(endpoint.close)
  const catalog = ModelCatalog.fromText(JSON.stringify({ providers: { p: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: endpoint.gateway } }, models: { m: { provider: "p", wire: "fixture", max_output: 128 } } }))
  const services = new Services({ default: { mode: "cloud", gateway: endpoint.gateway, token: "account" } }, catalog)
  assert.equal(new Services({ default: { mode: "cloud", gateway: endpoint.gateway, token: "account" }, transcription: { mode: "self-host", endpoint: "http://localhost:8620/v1/transcribe" } }, catalog).speech, undefined, "a self-hosted ASR endpoint answers bounded utterances only")
  const heard = collect()
  const stream = await services.speech!.open({ onEvent: heard.onEvent, owner: true, maxDurationMs: 60_000 })
  stream.input(new Uint8Array(32_000).fill(1))
  stream.input(new Uint8Array(6_400).fill(2))
  assert.throws(() => stream.input(new Uint8Array(3)), /whole PCM16 samples/)
  stream.close()
  stream.input(new Uint8Array(2)) // Sound after close is not carried.
  await heard.ended()
  assert.deepEqual(heard.events.map(event => event.kind), ["utterance", "dropped", "utterance", "end"])
  assert.deepEqual(heard.events[0], { kind: "utterance", utterance: { sequence: 0, start: 1_600, end: 48_000, text: "Hello.", model: observation.model, owner: { label: "unknown", revision: "none", reason: "not_enrolled" } } })
  assert.deepEqual(heard.events[1], { kind: "dropped", sequence: 1, start: 50_000, end: 90_000, reason: "transcription_failed" })
  assert.deepEqual(heard.events[3], { kind: "end" })
  assert.equal(Buffer.concat(endpoint.received).length, 38_400)
})

test("a speech stream ends on refusal, on a broken sequence and on its owner's abort; admission failures name their cause", async t => {
  let step = 0
  const endpoint = await speechEndpoint(wire => {
    step++
    if (step === 1) { wire.send(JSON.stringify({ type: "error", code: "speech_not_offered" })); wire.close(); return }
    ready(wire)
    if (step === 2) wire.send(JSON.stringify({ type: "utterance", sequence: 1, start: 0, end: 16_000, text: "x", model: observation.model }))
    if (step === 3) wire.send(JSON.stringify({ type: "utterance", sequence: 0, start: 0, end: 16_000, text: "x", model: `sha256:${"c".repeat(64)}` }))
    if (step === 4) wire.send(JSON.stringify({ type: "error", code: "budget_exhausted" }))
  })
  t.after(endpoint.close)
  const streams = new RemoteSpeechStreams(`${endpoint.gateway}/audio/stream`, "account")
  await assert.rejects(streams.open({ onEvent: () => {} }), (error: SpeechFault) => error.code === "speech_not_offered")
  for (const expected of [/invalid speech span/, /invalid speech utterance/]) {
    const heard = collect()
    await streams.open({ onEvent: heard.onEvent })
    await heard.ended()
    assert.match((heard.events[0] as { error: Error }).error.message, expected)
  }
  const refused = collect()
  await streams.open({ onEvent: refused.onEvent })
  await refused.ended()
  assert.equal(((refused.events[0] as { error: Error }).error as SpeechFault).code, "budget_exhausted")
  const controller = new AbortController(), aborted = collect()
  const stream = await streams.open({ onEvent: aborted.onEvent, signal: controller.signal })
  controller.abort()
  await aborted.ended()
  assert.match((aborted.events[0] as { error: Error }).error.message, /aborted/)
  stream.close() // idempotent after the end
  await assert.rejects(new RemoteSpeechStreams(`${endpoint.gateway}/audio/stream`, "stranger").open({ onEvent: () => {} }), (error: SpeechFault) => error.code === "speech_access_refused")
  await assert.rejects(new RemoteSpeechStreams(`${endpoint.gateway}/audio/stream`, "elsewhere").open({ onEvent: () => {} }), (error: SpeechFault) => error.code === "speech_not_offered" && error instanceof LiveFault, "a Cloud that composes no stream is not unreachable: it does not offer one")
  assert.throws(() => new RemoteSpeechStreams("http://cloud.example/api/inference/audio/stream", "account"), /requires_https/)
})
