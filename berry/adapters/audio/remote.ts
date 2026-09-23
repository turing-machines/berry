import { randomUUID } from "node:crypto"
import { readResponseBytes } from "../../utils/http.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import type { AcousticFeatures, AcousticObservation, OwnerVoiceObservation, OwnerVoiceRecognition, SpeechTranscription, Transcript } from "../../world/audio.ts"

export const MAX_AUDIO_SAMPLES = 240_000

/** How long a request waits its turn at a full pool before the refusal is its answer. */
const PATIENCE_MS = 30_000
/** A caller waiting at a full pool asks again at least this often: the pool's other callers may be elsewhere. */
const RECHECK_MS = 250
/** An instance that did not answer is left out of the choice this long; its utterances go to the others. */
const DOWN_MS = 5_000

type Instance = { readonly url: string; inflight: number; full: boolean; downUntil: number }

/** One bounded utterance. Streaming transport has a separate lifetime and must
 * not pretend that independent requests preserve recurrent model state.
 * The door is a pool of instances: each utterance goes to the instance with the fewest of this door's requests in
 * flight among those neither full nor down, so one caller spreads over every container and host it is given.
 * `audio_at_capacity` is a turn to wait for, never an answer: another instance is tried first, then the request waits
 * in arrival order until one of this door's requests ends (dev 2026-09-23: two recordings at once on a one-slot ASR
 * pool lost 8 utterances as "transcribe_failed" in two minutes, one recording alone lost none). An instance that does
 * not answer is left out for a while and the utterance, idempotent inference, goes to another. */
class RemoteAudio {
  readonly #instances: readonly Instance[]
  readonly #key: string | undefined
  readonly #fetch: typeof globalThis.fetch
  readonly #waiting: (() => void)[] = []
  constructor(endpoints: readonly string[], key?: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    if (endpoints.length === 0 || new Set(endpoints).size !== endpoints.length) throw new Error("invalid_audio_endpoint")
    for (const endpoint of endpoints) {
      const url = new URL(endpoint)
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("invalid_audio_endpoint")
    }
    this.#instances = endpoints.map(url => ({ url, inflight: 0, full: false, downUntil: 0 }))
    this.#key = key
    this.#fetch = fetch
  }

  protected async request(pcm16: Uint8Array, signal?: AbortSignal): Promise<unknown> {
    if (!pcm16.byteLength || pcm16.byteLength % 2 || pcm16.byteLength > MAX_AUDIO_SAMPLES * 2) throw new Error("invalid_audio_pcm")
    const body = JSON.stringify({ pcm16: Buffer.from(pcm16).toString("base64") })
    const deadline = performance.now() + PATIENCE_MS
    // Who already waits goes first: a request that arrives at a queue takes its place behind it.
    if (this.#waiting.length > 0) await this.#turn(signal, deadline)
    let failure: Error | undefined
    for (;;) {
      const instance = this.#choose()
      if (instance === undefined) {
        if (performance.now() >= deadline) throw failure ?? new Error("audio_http_503")
        await this.#turn(signal, deadline)
        continue
      }
      instance.inflight++
      const timeout = AbortSignal.timeout(30_000)
      let response: Response
      try {
        response = await this.#fetch(instance.url, {
          method: "POST", redirect: "error",
          headers: { "content-type": "application/json", "idempotency-key": randomUUID(), ...(this.#key ? { authorization: `Bearer ${this.#key}` } : {}) },
          body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
      } catch (error) {
        this.#ended(instance)
        if (signal?.aborted || this.#instances.length === 1) throw error
        // An instance that did not answer is left out for a while; the utterance goes to another.
        instance.downUntil = performance.now() + DOWN_MS
        failure = error instanceof Error ? error : new Error(String(error))
        continue
      }
      if (response.ok) {
        try { return parseJson(new TextDecoder("utf-8", { fatal: true }).decode(await readResponseBytes(response, 262_144))) }
        finally { this.#ended(instance) }
      }
      const refusal = response.status === 503
        ? await readResponseBytes(response, 4096).then(bytes => parseJson(new TextDecoder().decode(bytes)) as { error?: unknown } | undefined).catch(() => undefined)
        : (await response.body?.cancel(), undefined)
      instance.inflight--
      if (refusal?.error !== "audio_at_capacity") { this.#next(); throw new Error(`audio_http_${response.status}`) }
      // A refusal for capacity freed no slot, so it wakes nobody: only a request the pool served makes room.
      instance.full = true
      failure = new Error("audio_http_503")
    }
  }

  /** The least loaded instance that is neither full nor down, if any. */
  #choose(): Instance | undefined {
    const now = performance.now()
    let best: Instance | undefined
    for (const instance of this.#instances) {
      if (instance.full || instance.downUntil > now) continue
      if (best === undefined || instance.inflight < best.inflight) best = instance
    }
    return best
  }

  #ended(instance: Instance): void {
    instance.inflight--
    instance.full = false
    this.#next()
  }

  /** Waits until a request of this door ends, a recheck is due, the patience is spent or the caller leaves. A waiter
   * asks every instance again: capacity another caller freed is not seen here. */
  async #turn(signal: AbortSignal | undefined, deadline: number): Promise<void> {
    signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const leave = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", aborted); const at = this.#waiting.indexOf(done); if (at >= 0) this.#waiting.splice(at, 1) }
      const done = (): void => { leave(); resolve() }
      const aborted = (): void => { leave(); reject(signal!.reason) }
      const timer = setTimeout(done, Math.max(0, Math.min(RECHECK_MS, deadline - performance.now())))
      this.#waiting.push(done)
      signal?.addEventListener("abort", aborted, { once: true })
    })
    for (const instance of this.#instances) instance.full = false
  }

  /** A request ended: the first waiter asks now. */
  #next(): void { this.#waiting[0]?.() }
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
  const unit = (n: unknown): boolean => n === undefined || (typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1)
  if (Object.keys(v).some(key => !["label", "revision", "reason", "model", "policy", "probability", "similarity", "seconds"].includes(key))
    || !["owner", "other", "unknown"].includes(String(v.label))
    || v.reason !== undefined && (typeof v.reason !== "string" || !["not_enrolled", "not_offered", "model_changed", "profile_changed", "policy_changed", "too_short"].includes(v.reason))
    || !unit(v.probability)
    || v.similarity !== undefined && (typeof v.similarity !== "number" || !Number.isFinite(v.similarity) || Math.abs(v.similarity) > 1.000001)
    || v.seconds !== undefined && (typeof v.seconds !== "number" || !Number.isFinite(v.seconds) || v.seconds < 0)) return fail()
  // A decided label always says the belief behind it, under the profile and policy that judged it.
  if (v.label !== "unknown" && (v.revision === "none" || typeof v.probability !== "number" || v.model === undefined || v.policy === undefined)) return fail()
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
