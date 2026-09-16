import { randomUUID } from "node:crypto"
import { readResponseBytes } from "../../utils/http.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import type { AcousticFeatures, AcousticObservation } from "../../world/audio.ts"

export const MAX_AUDIO_SAMPLES = 240_000

/** One bounded utterance. Streaming transport has a separate lifetime and must
 * not pretend that independent requests preserve recurrent model state. */
export class RemoteAcousticFeatures implements AcousticFeatures {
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
  async extract(pcm16: Uint8Array, signal?: AbortSignal): Promise<AcousticObservation> {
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
    const value: unknown = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(await readResponseBytes(response, 262_144)))
    return acousticObservation(value, pcm16.byteLength / 2)
  }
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
