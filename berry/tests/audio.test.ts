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
  assert.throws(() => new RemoteAcousticFeatures("https://user:secret@example.com"), /invalid_audio_endpoint/)
})

test("acoustic observations retain source ranges and reject fabricated vector evidence", async () => {
  const provider = new RemoteAcousticFeatures("http://localhost:8610/v1/features", "worker", async () => Response.json(observation))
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
    return Response.json(String(url).endsWith("identify") ? { label: "unknown", revision: "none", reason: "not_enrolled" } : { model: observation.model, samples: 16000, text: "Привет." })
  }
  const access = { default: { mode: "cloud" as const, gateway, token: "account" } }
  const services = new Services(access, catalog, fetch)
  assert.equal((await services.transcription!.transcribe(new Uint8Array(32000))).text, "Привет.")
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
    await assert.rejects(new RemoteTranscription("http://localhost/v1/transcribe", undefined, async () => Response.json(value)).transcribe(pcm), /invalid_transcription_response/)
  }
  const controller = new AbortController()
  const adapter = new RemoteTranscription("http://localhost/v1/transcribe", undefined, async (_, options) => {
    controller.abort()
    options!.signal!.throwIfAborted()
    return Response.json(good)
  })
  await assert.rejects(adapter.transcribe(pcm, controller.signal), { name: "AbortError" })
  await assert.rejects(new RemoteTranscription("http://localhost/v1/transcribe", undefined, async () => new Response(null, { status: 503 })).transcribe(pcm), /audio_http_503/)
})

test("owner evidence requires a profile revision and calibrated model/policy metadata", async () => {
  const good = { label: "owner", revision: randomUUID(), model: observation.model, policy: "b".repeat(64), similarity: 0.9 }
  for (const value of [{ ...good, revision: "none" }, { ...good, similarity: 2 }, { ...good, policy: "default" }, { ...good, model: "latest" }, { ...good, label: "unknown" }, { ...good, centroid: [1, 0] }]) {
    await assert.rejects(new RemoteOwnerVoice("http://localhost/identify", undefined, async () => Response.json(value)).identify(new Uint8Array(32000)), /invalid_owner_voice_response/)
  }
  assert.deepEqual(await new RemoteOwnerVoice("http://localhost/identify", undefined, async () => Response.json(good)).identify(new Uint8Array(32000)), good)
})
