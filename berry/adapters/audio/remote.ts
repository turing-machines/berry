import { randomUUID } from "node:crypto"
import { readResponseBytes } from "../../utils/http.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import type { AcousticFeatures, AcousticObservation, OwnerVoiceObservation, OwnerVoiceRecognition, SpeechTranscription, Transcript } from "../../world/audio.ts"

export const MAX_AUDIO_SAMPLES = 240_000

/** One bounded utterance. Streaming transport has a separate lifetime and must
 * not pretend that independent requests preserve recurrent model state. */
class RemoteAudio {
  readonly #endpoint: string
  readonly #key: string | undefined
  readonly #fetch: typeof globalThis.fetch
  constructor(endpoint: string, key?: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    const url = new URL(endpoint)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("invalid_audio_endpoint")
    this.#endpoint = endpoint
    this.#key = key
    this.#fetch = fetch
  }
  protected async request(pcm16: Uint8Array, signal?: AbortSignal): Promise<unknown> {
    if (!pcm16.byteLength || pcm16.byteLength % 2 || pcm16.byteLength > MAX_AUDIO_SAMPLES * 2) throw new Error("invalid_audio_pcm")
    const timeout = AbortSignal.timeout(30_000)
    const response = await this.#fetch(this.#endpoint, {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/json", "idempotency-key": randomUUID(), ...(this.#key ? { authorization: `Bearer ${this.#key}` } : {}) },
      body: JSON.stringify({ pcm16: Buffer.from(pcm16).toString("base64") }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`audio_http_${response.status}`)
    }
    return parseJson(new TextDecoder("utf-8", { fatal: true }).decode(await readResponseBytes(response, 262_144)))
  }
}

export class RemoteAcousticFeatures extends RemoteAudio implements AcousticFeatures {
  async extract(pcm16: Uint8Array, signal?: AbortSignal): Promise<AcousticObservation> {
    return acousticObservation(await this.request(pcm16, signal), pcm16.byteLength / 2)
  }
}

export class RemoteTranscription extends RemoteAudio implements SpeechTranscription {
  async transcribe(pcm16: Uint8Array, signal?: AbortSignal): Promise<Transcript> {
    const value = await this.request(pcm16, signal) as Transcript | null
    if (!value || typeof value !== "object" || Object.keys(value).sort().join() !== "model,samples,text" ||
      typeof value.model !== "string" || !/^sha256:[a-f0-9]{64}$/.test(value.model) || value.samples !== pcm16.byteLength / 2 ||
      typeof value.text !== "string" || Buffer.byteLength(value.text) > 65_536) throw new Error("invalid_transcription_response")
    return value
  }
}

export class RemoteOwnerVoice extends RemoteAudio implements OwnerVoiceRecognition {
  async identify(pcm16: Uint8Array, signal?: AbortSignal): Promise<OwnerVoiceObservation> {
    return ownerVoiceObservation(await this.request(pcm16, signal))
  }
}

/** An owner decision is metadata about a profile revision and a calibrated policy; a vector or PCM in it is refused. */
export function ownerVoiceObservation(value: unknown): OwnerVoiceObservation {
  const fail = (): never => { throw new Error("invalid_owner_voice_response") }
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== "object" || typeof v.revision !== "string" || !/^(none|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(v.revision)) return fail()
  if (v.model !== undefined && (typeof v.model !== "string" || !/^sha256:[a-f0-9]{64}$/.test(v.model))) return fail()
  if (v.policy !== undefined && (typeof v.policy !== "string" || !/^[a-f0-9]{64}$/.test(v.policy))) return fail()
  if (v.label === "unknown") {
    if (Object.keys(v).some(key => !["label", "revision", "reason", "model", "policy"].includes(key)) ||
      v.reason !== undefined && (typeof v.reason !== "string" || !["not_enrolled", "not_offered", "model_changed", "profile_changed", "policy_changed"].includes(v.reason))) return fail()
  } else if (!["owner", "other"].includes(String(v.label)) || Object.keys(v).sort().join() !== "label,model,policy,revision,similarity" ||
    v.revision === "none" || typeof v.similarity !== "number" || !Number.isFinite(v.similarity) || Math.abs(v.similarity) > 1.000001) return fail()
  return v as unknown as OwnerVoiceObservation
}

/** Validate evidence before it can become a durable profile or graph value. */
export function acousticObservation(value: unknown, samples: number): AcousticObservation {
  const fail = (): never => { throw new Error("invalid_audio_response") }
  if (!value || typeof value !== "object") return fail()
  const v = value as AcousticObservation
  if (typeof v.model !== "string" || !/^sha256:[a-f0-9]{64}$/.test(v.model) || v.samples !== samples || !Array.isArray(v.speech) || !Array.isArray(v.speakers) || v.speech.length > 64 || v.speakers.length > 30) return fail()
  const ranges = (rows: AcousticObservation["speech"]): void => {
    let end = 0
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end) || row.start < end || row.end <= row.start || row.end > samples) fail()
      end = row.end
    }
  }
  ranges(v.speech)
  ranges(v.speakers)
  let dimensions: number | undefined
  for (const row of v.speakers) {
    if (!v.speech.some(speech => row.start >= speech.start && row.end <= speech.end) || row.end - row.start < 8_000 || !Array.isArray(row.vector) || !row.vector.length || row.vector.length > 1024) return fail()
    dimensions ??= row.vector.length
    if (row.vector.length !== dimensions || row.vector.some((n: number) => typeof n !== "number" || !Number.isFinite(n)) || Math.abs(row.vector.reduce((sum: number, n: number) => sum + n * n, 0) - 1) > 0.01) return fail()
  }
  return v
}
