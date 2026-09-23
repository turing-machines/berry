import assert from "node:assert/strict"
import test from "node:test"
import { AccountClient, AccountError } from "../clients/app/src/account-client.ts"
import { base64Of, monoOf, pcm16FromFloat, resample, SPEECH_RATE } from "../clients/app/src/pcm.ts"
import { VoiceEnrollment, type VoiceEnrollmentState } from "../clients/app/src/voice-enrollment.ts"
import type { VoiceCapture } from "../clients/app/src/voice-capture-port.ts"


test("sound for a voice profile is brought to mono 16 kHz PCM16: any channels averaged, any rate resampled; a level clamps", () => {
  const stereo = monoOf(new Float32Array([0.2, 0.4, -1, 1, 0.5, 0.5]), 2)
  assert.deepEqual(Array.from(stereo).map(value => Math.round(value * 100) / 100), [0.3, 0, 0.5], "interleaved channels average to one")
  assert.equal(monoOf(new Float32Array(3), 1).length, 3)
  const second = resample(new Float32Array(48_000).fill(0.5), 48_000, SPEECH_RATE)
  assert.equal(pcm16FromFloat(second).length, SPEECH_RATE * 2, "a second at a phone's 48 kHz is a second at 16 kHz")
  assert.deepEqual(Array.from(resample(new Float32Array([0, 3, 6, 9, 12, 15]), 48_000, 16_000)), [3, 12], "going down averages the band")
  assert.deepEqual(Array.from(resample(new Float32Array([0, 1]), 8_000, 16_000)), [0, 0.5, 1, 1], "going up interpolates")
  assert.deepEqual(Array.from(new Int16Array(pcm16FromFloat(new Float32Array([2, -2, 0.5])).buffer)), [32767, -32768, 16384])
  assert.equal(base64Of(new Uint8Array([104, 105])), "aGk=")
})

test("the account client reads, enrolls and removes the voice profile under its revision, with one key per paid enrollment", async () => {
  const calls: Readonly<{ url: string; method: string; headers: Record<string, string>; body?: string }>[] = []
  let answer: () => Response = () => Response.json({ revision: "none", enrolled: false, model: null })
  const client = new AccountClient("https://cloud.example", async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers as Record<string, string>).entries()), ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    return answer()
  })
  assert.deepEqual(await client.voiceProfile(), { revision: "none", enrolled: false, model: null })
  assert.equal(calls[0]!.url, "https://cloud.example/api/account/voice")
  answer = () => Response.json({ revision: "11111111-2222-3333-4444-555555555555", enrolled: true, model: "sha256:" + "a".repeat(64) })
  const saved = await client.enrollVoice(new Uint8Array([1, 0, 2, 0]), "none", "desktop")
  assert.equal(saved.enrolled, true)
  assert.equal(calls[1]!.method, "POST")
  assert.deepEqual(JSON.parse(calls[1]!.body!), { pcm16: "AQACAA==", revision: "none", device: "desktop" }, "the device the voice was taken on names its part of the profile")
  assert.match(calls[1]!.headers["idempotency-key"] ?? "", /^[a-zA-Z0-9-]{32,36}$/)
  assert.equal(calls[1]!.headers["content-type"], "application/json")
  answer = () => Response.json({ revision: "22222222-2222-3333-4444-555555555555", enrolled: false, model: null })
  await client.removeVoice(saved.revision)
  assert.equal(calls[2]!.method, "DELETE")
  assert.deepEqual(JSON.parse(calls[2]!.body!), { revision: saved.revision })
  answer = () => Response.json({ error: { code: "voice_route_absent" } }, { status: 404 })
  await assert.rejects(client.enrollVoice(new Uint8Array(2), "none", "web"), (error: AccountError) => error.status === 404 && /not available on this Berry yet/.test(error.message))
  answer = () => Response.json({ error: { code: "voice_enrollment_needs_more_speech" } }, { status: 422 })
  await assert.rejects(client.enrollVoice(new Uint8Array(2), "none", "web"), /too little speech/)
})

test("enrollment listens for a bounded while, keeps only enough speech, saves under the revision it read and starts over when the profile moved", async () => {
  const states: VoiceEnrollmentState[] = []
  let profile = { revision: "none", enrolled: false, model: null as string | null }
  const requests: string[] = []
  let refuse: AccountError | undefined
  const client = { voiceProfile: async () => profile, enrollVoice: async (sample: Uint8Array, revision: string, device: string) => {
    requests.push(`enroll:${revision}:${sample.length}:${device}`)
    if (refuse) throw refuse
    profile = { revision: "11111111-2222-3333-4444-555555555555", enrolled: true, model: "sha256:" + "a".repeat(64) }
    return profile
  }, removeVoice: async (revision: string) => { requests.push(`remove:${revision}`); profile = { revision: "22222222-2222-3333-4444-555555555555", enrolled: false, model: null }; return profile } } as unknown as AccountClient
  let heard = 12
  const capture: VoiceCapture = async ({ seconds, signal, onLevel }) => {
    onLevel?.(0.2, 1000)
    await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener("abort", () => resolve(), { once: true }); setTimeout(resolve, 20) })
    return new Uint8Array(Math.min(heard, seconds) * SPEECH_RATE * 2)
  }
  const enrollment = new VoiceEnrollment(client, capture, state => states.push(state), "desktop")
  await enrollment.refresh()
  assert.deepEqual(states.at(-1), { phase: "idle", profile: { revision: "none", enrolled: false, model: null } })
  await enrollment.listen()
  assert.equal(states.some(state => state.phase === "listening" && state.level === 0.2 && state.elapsedMs === 1000), true)
  assert.equal(states.at(-1)?.phase, "captured")
  assert.equal(enrollment.capturedSeconds, 12)
  await enrollment.save()
  assert.deepEqual(requests, [`enroll:none:${12 * SPEECH_RATE * 2}:desktop`])
  assert.equal(states.at(-1)?.phase, "idle")
  assert.equal(states.at(-1)?.profile?.enrolled, true)
  assert.match(states.at(-1)?.notice ?? "", /saved/)
  heard = 8
  await enrollment.listen()
  assert.equal(states.at(-1)?.phase, "idle")
  assert.match(states.at(-1)?.error ?? "", /at least 10 seconds/, "too short a sample is not offered to Cloud")
  heard = 12
  await enrollment.listen()
  refuse = new AccountError("Your voice profile changed elsewhere.", 409, "voice_profile_changed")
  profile = { ...profile, revision: "33333333-2222-3333-4444-555555555555" }
  await enrollment.save()
  assert.equal(states.at(-1)?.phase, "idle")
  assert.equal(states.at(-1)?.profile?.revision, "33333333-2222-3333-4444-555555555555", "a moved profile is read again")
  assert.match(states.at(-1)?.error ?? "", /changed elsewhere/)
  refuse = undefined
  await enrollment.remove()
  assert.equal(requests.at(-1), "remove:33333333-2222-3333-4444-555555555555")
  assert.equal(states.at(-1)?.profile?.enrolled, false)
  const stopped = new VoiceEnrollment(client, capture, state => states.push(state), "desktop")
  await stopped.refresh()
  heard = 12
  const listening = stopped.listen()
  stopped.stop()
  await listening
  assert.equal(states.at(-1)?.phase, "captured", "the person's stop keeps what was heard")
})
