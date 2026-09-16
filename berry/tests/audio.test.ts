import assert from "node:assert/strict"
import test from "node:test"
import { RemoteAcousticFeatures, acousticObservation } from "../adapters/audio/remote.ts"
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
