import assert from "node:assert/strict"
import test from "node:test"
import { AccountClient, AccountError } from "../clients/app/src/account-client.ts"
import { base64Of, pcm16FromFloat, resample, wavToPcm16, SPEECH_RATE } from "../clients/app/src/pcm.ts"
import { VoiceEnrollment, type VoiceEnrollmentState } from "../clients/app/src/voice-enrollment.ts"
import type { VoiceCapture } from "../clients/app/src/voice-capture-port.ts"

const wav = (rate: number, channels: number, frames: number, kind: 1 | 3 = 1): Uint8Array => {
  const width = kind === 1 ? 2 : 4, data = frames * channels * width
  const bytes = new Uint8Array(44 + data), view = new DataView(bytes.buffer)
  const ascii = (at: number, text: string) => { for (let i = 0; i < 4; i++) bytes[at + i] = text.charCodeAt(i) }
  ascii(0, "RIFF"); view.setUint32(4, 36 + data, true); ascii(8, "WAVE"); ascii(12, "fmt "); view.setUint32(16, 16, true)
  view.setUint16(20, kind, true); view.setUint16(22, channels, true); view.setUint32(24, rate, true); view.setUint32(28, rate * channels * width, true)
  view.setUint16(32, channels * width, true); view.setUint16(34, width * 8, true); ascii(36, "data"); view.setUint32(40, data, true)
  for (let frame = 0; frame < frames; frame++) for (let channel = 0; channel < channels; channel++) {
    const value = Math.sin(frame / 20) * (channel === 0 ? 0.5 : 0.25)
    if (kind === 1) view.setInt16(44 + (frame * channels + channel) * 2, Math.round(value * 32767), true)
    else view.setFloat32(44 + (frame * channels + channel) * 4, value, true)
  }
  return bytes
}

test("sound for a voice profile is brought to mono 16 kHz PCM16: files of either sample kind, any rate and channels; a level clamps", () => {
  const stereo = wavToPcm16(wav(48_000, 2, 48_000))
  assert.equal(stereo.length, SPEECH_RATE * 2, "a second of stereo 48 kHz is a second of mono 16 kHz")
  const floats = wavToPcm16(wav(16_000, 1, 8_000, 3))
  assert.equal(floats.length, 16_000)
  assert.equal(new DataView(floats.buffer).getInt16(2, true), Math.round(Math.sin(1 / 20) * 0.5 * 32767))
  assert.throws(() => wavToPcm16(new Uint8Array(10)), /not a WAV/)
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
  const saved = await client.enrollVoice(new Uint8Array([1, 0, 2, 0]), "none")
  assert.equal(saved.enrolled, true)
  assert.equal(calls[1]!.method, "POST")
  assert.deepEqual(JSON.parse(calls[1]!.body!), { pcm16: "AQACAA==", revision: "none" })
  assert.match(calls[1]!.headers["idempotency-key"] ?? "", /^[a-zA-Z0-9-]{32,36}$/)
  assert.equal(calls[1]!.headers["content-type"], "application/json")
  answer = () => Response.json({ revision: "22222222-2222-3333-4444-555555555555", enrolled: false, model: null })
  await client.removeVoice(saved.revision)
  assert.equal(calls[2]!.method, "DELETE")
  assert.deepEqual(JSON.parse(calls[2]!.body!), { revision: saved.revision })
  answer = () => Response.json({ error: { code: "voice_route_absent" } }, { status: 404 })
  await assert.rejects(client.enrollVoice(new Uint8Array(2), "none"), (error: AccountError) => error.status === 404 && /not available on this Berry yet/.test(error.message))
  answer = () => Response.json({ error: { code: "voice_enrollment_needs_five_seconds" } }, { status: 422 })
  await assert.rejects(client.enrollVoice(new Uint8Array(2), "none"), /too little speech/)
})

test("enrollment listens for a bounded while, keeps only enough speech, saves under the revision it read and starts over when the profile moved", async () => {
  const states: VoiceEnrollmentState[] = []
  let profile = { revision: "none", enrolled: false, model: null as string | null }
  const requests: string[] = []
  let refuse: AccountError | undefined
  const client = { voiceProfile: async () => profile, enrollVoice: async (sample: Uint8Array, revision: string) => {
    requests.push(`enroll:${revision}:${sample.length}`)
    if (refuse) throw refuse
    profile = { revision: "11111111-2222-3333-4444-555555555555", enrolled: true, model: "sha256:" + "a".repeat(64) }
    return profile
  }, removeVoice: async (revision: string) => { requests.push(`remove:${revision}`); profile = { revision: "22222222-2222-3333-4444-555555555555", enrolled: false, model: null }; return profile } } as unknown as AccountClient
  let heard = 8
  const capture: VoiceCapture = async ({ seconds, signal, onLevel }) => {
    onLevel?.(0.2, 1000)
    await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener("abort", () => resolve(), { once: true }); setTimeout(resolve, 20) })
    return new Uint8Array(Math.min(heard, seconds) * SPEECH_RATE * 2)
  }
  const enrollment = new VoiceEnrollment(client, capture, state => states.push(state))
  await enrollment.refresh()
  assert.deepEqual(states.at(-1), { phase: "idle", profile: { revision: "none", enrolled: false, model: null } })
  await enrollment.listen()
  assert.equal(states.some(state => state.phase === "listening" && state.level === 0.2 && state.elapsedMs === 1000), true)
  assert.equal(states.at(-1)?.phase, "captured")
  assert.equal(enrollment.capturedSeconds, 8)
  await enrollment.save()
  assert.deepEqual(requests, [`enroll:none:${8 * SPEECH_RATE * 2}`])
  assert.equal(states.at(-1)?.phase, "idle")
  assert.equal(states.at(-1)?.profile?.enrolled, true)
  assert.match(states.at(-1)?.notice ?? "", /saved/)
  heard = 3
  await enrollment.listen()
  assert.equal(states.at(-1)?.phase, "idle")
  assert.match(states.at(-1)?.error ?? "", /at least 5 seconds/, "too short a sample is not offered to Cloud")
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
  const stopped = new VoiceEnrollment(client, capture, state => states.push(state))
  await stopped.refresh()
  heard = 12
  const listening = stopped.listen()
  stopped.stop()
  await listening
  assert.equal(states.at(-1)?.phase, "captured", "the person's stop keeps what was heard")
})
