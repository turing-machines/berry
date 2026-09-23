import type { Memory } from "../memory/memory.ts"
import type { World } from "../world/world.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import type { Address } from "../memory/address.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { LiveFault } from "../model.ts"
import { SPEECH_RATE, type RecordingSounds, type SoundKeeping, type SpeechEvent, type SpeechStream, type SpeechStreams, type VoiceDevice } from "../world/audio.ts"
import type { AudioRates, AudioSource } from "../world/media.ts"
import type { Recording, RecordingOptions } from "../world/recording.ts"
import type { Recordings } from "../world/recordings.ts"
import { MediaSessions, type MediaSessionLifecycle } from "./media-sessions.ts"

/** The source a captured recording names in its metadata; the model's own recordings name what they like. */
export const CAPTURE_SOURCE = "microphone"
/** One chunk of a captured recording: the caller's settled words with their span on the capture's sample clock,
 * or a span the stream heard but could not carry. Sequence numbers are contiguous, so a gap is never silence.
 * Model identities are bare hex digests here: in a retained value a `sha256:` spelling is a graph reference. */
export type CaptureChunk =
  | Readonly<{ kind: "utterance"; start: number; end: number; text: string; model: string; owner?: Json; played?: true }>
  | Readonly<{ kind: "gap"; start: number; end: number; reason: string; played?: true }>
const digest = (identity: string): string => identity.replace(/^sha256:/, "")

/** Owns the live capture behind a passive recording. The road's sound goes to the speech stream and is kept lane by
 * lane beside the transcript, every settled utterance is appended as one chunk of the one open recording, and the
 * recording closes when the capture ends, by the person's stop or by the loss of the road. The manifest on the root
 * line is the only durable state of the graph; a capture whose process is gone leaves a recording that recovery
 * closes, since nothing captures it any more. */
export class Recorders extends MediaSessions<BoundRecording, RecordingOptions> {
  readonly #recordings: Recordings
  readonly #speech: SpeechStreams | undefined
  readonly #sounds: RecordingSounds | undefined
  readonly #utcNow: () => string
  readonly #logger: Logger | undefined
  readonly #routine: Address | undefined
  readonly #memory: Memory
  readonly #world: World
  readonly #wait: (ms: number) => Promise<void>
  protected readonly refusal = "recording is unavailable in this composition"
  protected readonly noun = "recording"
  protected readonly maxDurationMs = 8 * 60 * 60_000
  protected readonly durationWords = "recording duration must be between 1 ms and 8 hours"

  /** `wait` is the capture's clock for pauses between reopens of a lost stream. */
  constructor(recordings: Recordings, speech: SpeechStreams | undefined, sounds: RecordingSounds | undefined, memory: Memory, world: World, utcNow: () => string, logger?: Logger, routine?: Address,
    wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms).unref())) {
    super()
    this.#recordings = recordings
    this.#speech = speech
    this.#sounds = sounds
    this.#memory = memory
    this.#world = world
    this.#utcNow = utcNow
    this.#logger = logger
    this.#routine = routine
    this.#wait = wait
  }

  /** Whether this composition can transcribe a microphone at all: Cloud offers a speech stream. */
  get offered(): boolean { return this.#speech !== undefined }

  protected async open(options: RecordingOptions, lifecycle: MediaSessionLifecycle): Promise<BoundRecording> {
    const began = this.#utcNow()
    const sessid = options.sessid === undefined ? this.#routine === undefined ? undefined : await this.#world.launch(this.#routine, appendValue(this.#memory, {})) : parseReference(options.sessid, "media session")
    if (sessid !== undefined) {
      const origin = readEvent(this.#memory, sessid), state = this.#world.execution(sessid)
      const model = origin.kind === "origin" ? readContextDescriptor(this.#memory, origin.target).model : undefined
      if (model?.class !== "live" || model.role !== "speech" || state === undefined || state.status === "terminal" || state.control !== undefined) throw new Error("capture requires an open recording invocation")
    }
    // open() answers the manifest's address; the recording's identity is the id the manifest carries.
    const manifest = this.#value(await this.#recordings.open({ source: CAPTURE_SOURCE, began, rate: SPEECH_RATE, ...(sessid === undefined ? {} : { session: reference(sessid) }) }))
    const id = manifest?.["id"]
    if (typeof id !== "string") throw new Error("recording manifest has no identity")
    const recording = new BoundRecording(this.#recordings, id, options, this.#utcNow, lifecycle, this.#logger, this.#wait, this.#sounds)
    try { await recording.open(this.#speech!) }
    catch (error) {
      await this.#recordings.close(id, undefined, undefined, this.#utcNow()).catch(() => undefined)
      throw error
    }
    return recording
  }

  /** Captured recordings left open by a process that is gone are closed: the road that fed them ended with it. */
  async recover(): Promise<void> {
    if (this.current !== undefined) throw new Error("recording recovery requires an idle composition")
    for (const address of this.#recordings.list()) {
      const manifest = this.#value(address)
      const metadata = typeof manifest?.["metadata"] === "string" ? this.#value(parseReference(manifest["metadata"], "recording metadata")) : undefined
      if (metadata?.["source"] !== CAPTURE_SOURCE || typeof manifest?.["id"] !== "string") continue
      await this.#recordings.close(manifest["id"], undefined, undefined, this.#utcNow())
    }
  }

  #value(address: Address): Readonly<Record<string, Json>> | undefined {
    const block = this.#memory.get(address)
    if (block === undefined) return undefined
    try { const value = decodeJson(block.data()); return isJsonObject(value) ? value : undefined } catch { return undefined }
  }
}

/** A stop flushes the streams before the recording closes, so the last words are chunks and not a loss. */
const FLUSH_MS = 35_000
/** Sound kept since the last settled span, to hand a reopened stream what the lost one never settled: a minute. */
const UNSETTLED_BYTES = SPEECH_RATE * 2 * 60
/** Sound goes to a stream at most this fast, so a reopened stream's catch-up stays under the Cloud's four-times-real-time
 * refusal and the wire's capacity, whatever else is queued: live sound is 32 KB/s, the rest drains the backlog. */
const PACE_BYTES_PER_SECOND = 80_000
const PACE_BURST = 16_000
/** Reopens in a row before the loss is the recording's end; a stream that stood this long resets the count. */
const REOPENS = 8
const STOOD_MS = 30_000
/** A stream lost by its road, not refused on its merits: a restarted Cloud, a lost wire, a worker gone. Any other
 * fault (no access, no budget, not offered, the duration spent) is the recording's end. */
const TRANSIENT = new Set(["speech_unreachable", "speech_unavailable", "speech_connection_lost", "speech_access_ended", "speech_at_capacity",
  "speech_transport_capacity_exceeded", "speech_setup_timeout", "speech_close_timeout", "speech_admission_failed", "invalid_speech_message"])
const transient = (error: Error): boolean => !(error instanceof LiveFault) || TRANSIENT.has(error.code)
/** The belief that the microphone is the owner while a call plays on the computer, and how near the call's words
 * must be to a microphone utterance to count as that call. */
const CALL_PRIOR = 0.7
const CALL_NEARBY = SPEECH_RATE * 30
/** A microphone utterance waits this long for the computer's words of the same moment before it is judged. */
const ECHO_HOLD_MS = 6_000
/** The computer's words are compared within this margin of a microphone utterance's span, on the capture's clock. */
const ECHO_MARGIN = SPEECH_RATE
/** A microphone utterance whose words the computer played at the same moment, at least this share of them, is the
 * speakers heard through the microphone and not a second speaker. */
const ECHO_SHARE = 0.6
const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(word => word !== "")
/** A microphone utterance whose loudness follows the computer's, at some delay, at least this closely, is the
 * speakers heard again: a laptop's microphone heard a played lecture as other words entirely (desktop 2026-09-23:
 * "The quicker is the impossible of classes" for "Mister Quilter is the apostle of the middle classes"), so the
 * words alone could not tell it. Set on that recording's scores (echo ≥ 0.6); a voice over silence scores near 0. */
const ECHO_CORRELATION = 0.5
/** Loudness is kept per 10 ms for a minute per lane; echo is looked for from 200 ms before to 500 ms after. */
const FRAME = SPEECH_RATE / 100
const ENVELOPE_FRAMES = 6000
const LAGS: readonly [number, number] = [-20, 50]

/** A lane's loudness every 10 ms on the capture's clock, the last minute of it. */
class Envelope {
  readonly #levels = new Float32Array(ENVELOPE_FRAMES)
  #frame = -1
  #newest = -1
  #energy = 0
  #count = 0

  /** Sound whose first sample stands at `at` on the capture's clock. */
  add(pcm16: Uint8Array, at: number): void {
    const view = new DataView(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength)
    for (let index = 0; index < pcm16.byteLength >> 1; index++) {
      const frame = Math.floor((at + index) / FRAME)
      if (frame !== this.#frame) { this.#flush(); this.#frame = frame }
      const sample = view.getInt16(index * 2, true) / 32768
      this.#energy += sample * sample
      this.#count++
    }
  }

  #flush(): void {
    if (this.#frame < 0 || this.#count === 0) return
    this.#levels[this.#frame % ENVELOPE_FRAMES] = Math.max(-80, 10 * Math.log10(this.#energy / this.#count + 1e-10))
    this.#newest = Math.max(this.#newest, this.#frame)
    this.#energy = 0
    this.#count = 0
  }

  level(frame: number): number | undefined {
    return frame < 0 || frame > this.#newest || frame <= this.#newest - ENVELOPE_FRAMES ? undefined : this.#levels[frame % ENVELOPE_FRAMES]
  }
}

/** How closely the microphone's loudness over a span follows the computer's at the best delay: Pearson's r. */
const echoScore = (microphone: Envelope, system: Envelope, start: number, end: number): number => {
  let best = 0
  for (let lag = LAGS[0]; lag <= LAGS[1]; lag++) {
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0
    for (let frame = Math.floor(start / FRAME); frame < Math.floor(end / FRAME); frame++) {
      const x = microphone.level(frame), y = system.level(frame - lag)
      if (x === undefined || y === undefined) continue
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y
    }
    if (n < 50) continue
    const variance = (n * sxx - sx * sx) * (n * syy - sy * sy)
    if (variance > 0) best = Math.max(best, (n * sxy - sx * sy) / Math.sqrt(variance))
  }
  return best
}

type LaneEvents = Readonly<{
  chunk: (chunk: CaptureChunk) => void
  done: () => void
  fail: (error: Error) => void
  warn: (event: string, data: Readonly<Record<string, Json>>) => void
}>

/** One source of the capture over as many speech streams as its road needs. Its spans are on the capture's clock: a
 * stream counts from its opening, the lane adds where that stream began and where the lane itself began. The sound
 * since the last settled span is kept, so a stream lost to its road (a Cloud restart ended every open recording,
 * desktop 2026-09-23) is reopened and handed what it never settled; sound that outgrew the keeping stands as a gap. */
class Lane {
  readonly #source: AudioSource
  readonly #origin: number
  readonly #speech: SpeechStreams
  readonly #events: LaneEvents
  readonly #wait: (ms: number) => Promise<void>
  readonly #remaining: () => number | undefined
  readonly #device: VoiceDevice | undefined
  #stream: SpeechStream | undefined
  /** Which stream is current: events of a lost one are not the lane's any more. */
  #generation = 0
  #streamOpened = 0
  #base = 0
  #fed = 0
  #settled = 0
  /** Unsettled sound from `#kept` on the lane's clock, and how much of it the current stream has been given. */
  #unsettled: Uint8Array[] = []
  #unsettledBytes = 0
  #kept = 0
  #given = 0
  #tokens = PACE_BURST
  #refilled = performance.now()
  #pacer: ReturnType<typeof setTimeout> | undefined
  #reopens = 0
  #reopening: Promise<void> | undefined
  #closedStream: SpeechStream | undefined
  #closeAsked = false
  finished = false

  constructor(source: AudioSource, origin: number, speech: SpeechStreams, events: LaneEvents, wait: (ms: number) => Promise<void>, remaining: () => number | undefined, device?: VoiceDevice) {
    this.#source = source
    this.#device = device
    this.#origin = origin
    this.#speech = speech
    this.#events = events
    this.#wait = wait
    this.#remaining = remaining
  }

  get reopening(): Promise<void> | undefined { return this.#reopening }
  /** Where the lane's heard sound ends on the capture's clock. */
  get heard(): number { return this.#origin + this.#fed }
  get settledAt(): number { return this.#origin + this.#settled }

  /** A stream from where the unsettled sound begins; it is handed that sound before anything newer. Only the
   * microphone asks whose voice it is: the computer's sound is never the person. */
  async connect(): Promise<void> {
    const generation = ++this.#generation
    const remaining = this.#remaining()
    const stream = await this.#speech.open({ owner: this.#source === "microphone", onEvent: event => { if (generation === this.#generation) this.#event(event) },
      ...(this.#source === "microphone" && this.#device !== undefined ? { device: this.#device } : {}),
      ...(remaining === undefined ? {} : { maxDurationMs: remaining }) })
    if (this.finished) { stream.close(); return }
    this.#stream = stream
    this.#streamOpened = performance.now()
    this.#base = this.#kept
    this.#given = 0
    this.pump()
  }

  /** A lane opened after the capture began stands its first stream in the background; until then its sound is kept. */
  start(): void {
    this.#reopening = this.connect().catch(error => {
      const cause = error instanceof Error ? error : new Error(String(error))
      if (transient(cause)) this.#lost(cause); else this.#events.fail(cause)
    }).finally(() => { if (this.#stream !== undefined || this.finished) this.#reopening = undefined })
  }

  input(pcm16: Uint8Array): void {
    this.#unsettled.push(pcm16.slice())
    this.#unsettledBytes += pcm16.byteLength
    this.#fed += pcm16.byteLength >> 1
    // Sound beyond the keeping is the oldest unsettled sound: it stands as a gap if no stream settles it first.
    while (this.#unsettledBytes > UNSETTLED_BYTES) this.#forget(this.#unsettled[0]!.byteLength)
    this.pump()
  }

  /** The oldest kept sound is dropped: what the current stream was already given of it stays given. */
  #forget(bytes: number): void {
    let left = bytes
    while (left > 0 && this.#unsettled.length > 0) {
      const head = this.#unsettled[0]!
      if (head.byteLength <= left) { this.#unsettled.shift(); left -= head.byteLength; this.#unsettledBytes -= head.byteLength; this.#given = Math.max(0, this.#given - head.byteLength) }
      else { this.#unsettled[0] = head.subarray(left); this.#unsettledBytes -= left; this.#given = Math.max(0, this.#given - left); left = 0 }
    }
    this.#kept += (bytes - left) >> 1
  }

  /** What the current stream has not been given goes to it under the pace; the rest waits for the next tick. */
  pump(): void {
    const stream = this.#stream
    if (stream === undefined || this.finished) return
    const now = performance.now()
    this.#tokens = Math.min(PACE_BURST, this.#tokens + (now - this.#refilled) * PACE_BYTES_PER_SECOND / 1000)
    this.#refilled = now
    let offset = 0
    for (const chunk of this.#unsettled) {
      if (offset + chunk.byteLength <= this.#given) { offset += chunk.byteLength; continue }
      const from = Math.max(0, this.#given - offset)
      const bytes = Math.min(chunk.byteLength - from, Math.floor(this.#tokens / 2) * 2)
      if (bytes <= 0) break
      stream.input(chunk.subarray(from, from + bytes))
      if (this.#stream !== stream) return // the stream ended under the send; its successor starts over
      this.#given += bytes
      this.#tokens -= bytes
      offset += chunk.byteLength
      if (from + bytes < chunk.byteLength) break
    }
    clearTimeout(this.#pacer)
    this.#pacer = undefined
    if (this.#given < this.#unsettledBytes) { this.#pacer = setTimeout(() => this.pump(), 50); this.#pacer.unref() }
    else if (this.#closeAsked && this.#closedStream !== stream) { this.#closedStream = stream; stream.close() }
  }

  /** The person stopped: the stream is closed once it holds every kept sound; a stream being reopened when it stands. */
  close(): void {
    this.#closeAsked = true
    if (this.#stream === undefined && this.#reopening === undefined && !this.finished) { this.finished = true; this.#events.done(); return }
    this.pump()
  }

  /** The flush's bound passed: what no stream settled is said as not heard, never dropped as silence. */
  abandon(): void {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.#pacer)
    if (this.#fed > this.#settled) this.#events.chunk({ kind: "gap", start: this.#origin + this.#settled, end: this.#origin + this.#fed, reason: "speech_flush_timeout", ...this.#played() })
  }

  #played(): Readonly<{ played?: true }> { return this.#source === "system" ? { played: true } : {} }

  #event(event: SpeechEvent): void {
    if (event.kind === "end") { this.#lost(event.error); return }
    const span = event.kind === "utterance" ? event.utterance : event
    const start = this.#origin + this.#base + span.start, end = this.#origin + this.#base + span.end
    this.#settle(this.#base + span.end)
    if (event.kind === "utterance") {
      const { text, model, owner } = event.utterance
      // Sound the recognizer heard nothing in, a residue of echo or noise, is no chunk: nothing was said.
      if (text.trim() === "") return
      const evidence = owner === undefined ? undefined : { ...owner, ...("model" in owner && owner.model !== undefined ? { model: digest(owner.model) } : {}) }
      this.#events.chunk({ kind: "utterance", start, end, text, model: digest(model), ...(evidence === undefined ? {} : { owner: evidence as unknown as Json }), ...this.#played() })
    } else this.#events.chunk({ kind: "gap", start, end, reason: event.reason, ...this.#played() })
  }

  /** Sound up to `end` on the lane's clock is settled: the keeping starts there. */
  #settle(end: number): void {
    this.#settled = Math.max(this.#settled, end)
    if (this.#settled > this.#kept) this.#forget(Math.min(this.#unsettledBytes, (this.#settled - this.#kept) * 2))
  }

  /** The current stream ended. Its flush after a close is the lane's end; a loss to the road opens another. */
  #lost(error: Error | undefined): void {
    this.#stream = undefined
    if (this.finished) return
    clearTimeout(this.#pacer)
    this.#pacer = undefined
    if (error === undefined && this.#closeAsked && this.#given >= this.#unsettledBytes) { this.finished = true; this.#events.done(); return }
    if (error !== undefined && !transient(error)) { this.finished = true; this.#events.fail(error); return }
    if (this.#streamOpened > 0 && performance.now() - this.#streamOpened >= STOOD_MS) this.#reopens = 0
    if (++this.#reopens > REOPENS) { this.finished = true; this.#events.fail(error ?? new LiveFault("speech_unavailable")); return }
    this.#events.warn("recording.reconnect", { source: this.#source, attempt: this.#reopens, error: error?.message ?? "stream ended before its close", unsettledSeconds: Math.round(this.#unsettledBytes / 3200) / 10 })
    const wait = Math.min(8000, 500 * 2 ** (this.#reopens - 1))
    this.#reopening = (async () => {
      await this.#wait(wait)
      while (!this.finished) {
        // Sound already gone from the keeping is a gap between the last settled span and what the new stream hears.
        if (this.#kept > this.#settled) { this.#events.chunk({ kind: "gap", start: this.#origin + this.#settled, end: this.#origin + this.#kept, reason: "speech_reconnect", ...this.#played() }); this.#settled = this.#kept }
        try { await this.connect(); return }
        catch (failure) {
          const cause = failure instanceof Error ? failure : new Error(String(failure))
          if (!transient(cause) || ++this.#reopens > REOPENS) { this.finished = true; this.#events.fail(cause); return }
          await this.#wait(Math.min(8000, 500 * 2 ** (this.#reopens - 1)))
        }
      }
    })().finally(() => { this.#reopening = undefined })
  }
}

/** One capture, one lane per source its road carries: the microphone from the start, the computer's own sound from
 * its first frame. A microphone utterance the computer played at the same moment is the speakers heard again and is
 * no line of its own; every other chunk lands in the recording as it settles. */
class BoundRecording implements Recording {
  readonly id: string
  readonly ready: Promise<AudioRates>
  readonly #recordings: Recordings
  readonly #options: RecordingOptions
  readonly #utcNow: () => string
  readonly #lifecycle: MediaSessionLifecycle
  readonly #logger: Logger | undefined
  readonly #timer: ReturnType<typeof setTimeout> | undefined
  readonly #began = performance.now()
  readonly #wait: (ms: number) => Promise<void>
  readonly #lanes = new Map<AudioSource, Lane>()
  readonly #sounds: RecordingSounds | undefined
  /** Each lane's sound as it is heard, from the capture clock's zero. */
  readonly #keepings = new Map<AudioSource, SoundKeeping>()
  #speech!: SpeechStreams
  #resolveReady!: (rates: AudioRates) => void
  #rejectReady!: (error: Error) => void
  #resolveFlushed!: () => void
  readonly #flushed: Promise<void>
  /** Microphone utterances waiting for the computer's words of their moment, and those words as they landed. */
  #held: { chunk: Extract<CaptureChunk, { kind: "utterance" }>; due: number }[] = []
  readonly #envelopes = new Map<AudioSource, Envelope>()
  /** Every judged microphone utterance's echo score and share of the computer's words, for the end's log. */
  readonly #judged: { at: number; r: number; words: number; echo: boolean }[] = []
  #played: { start: number; end: number; words: readonly string[] }[] = []
  #echoes = 0
  #judge: ReturnType<typeof setTimeout> | undefined
  #sequence = 0
  #chain = Promise.resolve()
  #ending: Promise<boolean> | undefined
  #finished = false
  #failure: Error | undefined

  constructor(recordings: Recordings, id: string, options: RecordingOptions, utcNow: () => string, lifecycle: MediaSessionLifecycle, logger: Logger | undefined, wait: (ms: number) => Promise<void>, sounds?: RecordingSounds) {
    this.#recordings = recordings
    this.#wait = wait
    this.#sounds = sounds
    this.id = id
    this.#options = options
    this.#utcNow = utcNow
    this.#lifecycle = lifecycle
    this.#logger = logger
    this.ready = new Promise((resolve, reject) => { this.#resolveReady = resolve; this.#rejectReady = reject })
    void this.ready.catch(() => undefined)
    this.#flushed = new Promise(resolve => { this.#resolveFlushed = resolve })
    if (options.maxDurationMs !== undefined) {
      this.#timer = setTimeout(() => { void this.close() }, options.maxDurationMs)
      this.#timer.unref()
    }
  }

  async open(speech: SpeechStreams): Promise<void> {
    this.#speech = speech
    try {
      await this.#lane("microphone").connect()
      this.#resolveReady({ input: SPEECH_RATE, output: SPEECH_RATE })
    } catch (error) {
      clearTimeout(this.#timer)
      this.#rejectReady(error instanceof Error ? error : new Error("speech stream failed to open"))
      throw error
    }
  }

  #lane(source: AudioSource): Lane {
    const held = this.#lanes.get(source)
    if (held !== undefined) return held
    // A lane begins where the capture's clock stands when its first sound arrives: both lanes are real time.
    const origin = source === "microphone" ? 0 : Math.round((performance.now() - this.#began) / 1000 * SPEECH_RATE)
    const lane = new Lane(source, origin, this.#speech, {
      chunk: chunk => this.#chunk(chunk),
      done: () => this.#settledLanes(),
      fail: error => this.#fail(error),
      warn: (event, data) => this.#logger?.warn(event, { recording: this.id, ...data }),
    }, this.#wait, () => this.#options.maxDurationMs === undefined ? undefined : Math.max(1000, Math.round(this.#options.maxDurationMs - (performance.now() - this.#began))), this.#options.device)
    this.#lanes.set(source, lane)
    return lane
  }

  input(pcm16: Uint8Array, source: AudioSource): void {
    if (this.#ending !== undefined || this.#finished) throw new Error("recording is closed")
    if (!this.#lanes.has("microphone")) throw new Error("recording is not ready")
    const fresh = !this.#lanes.has(source)
    const lane = this.#lane(source)
    const envelope = this.#envelopes.get(source) ?? new Envelope()
    this.#envelopes.set(source, envelope)
    envelope.add(pcm16, lane.heard)
    // The same samples the lane's streams hear, at the same place on the capture's clock.
    if (!this.#keepings.has(source) && this.#sounds !== undefined) this.#keepings.set(source, this.#sounds.keep(this.id, source, lane.heard))
    this.#keepings.get(source)?.write(pcm16)
    lane.input(pcm16)
    if (fresh) lane.start()
  }

  #chunk(chunk: CaptureChunk): void {
    if (chunk.kind === "utterance" && chunk.played === true) {
      this.#played.push({ start: chunk.start, end: chunk.end, words: words(chunk.text) })
      // What the computer played more than a minute before the newest words is no longer anyone's echo.
      this.#played = this.#played.filter(line => line.end >= chunk.end - SPEECH_RATE * 60)
    }
    if (chunk.kind === "utterance" && chunk.played !== true && this.#lanes.has("system")) {
      this.#held.push({ chunk, due: performance.now() + ECHO_HOLD_MS })
      this.#schedule()
      return
    }
    this.#append(chunk)
  }

  #schedule(): void {
    if (this.#judge !== undefined || this.#held.length === 0) return
    this.#judge = setTimeout(() => { this.#judge = undefined; this.#release(false); this.#schedule() }, Math.max(0, this.#held[0]!.due - performance.now()))
    this.#judge.unref()
  }

  /** Held microphone utterances whose wait is over (every one at the end) are judged against the computer's words. */
  #release(all: boolean): void {
    const now = performance.now()
    while (this.#held.length > 0 && (all || this.#held[0]!.due <= now)) {
      const { chunk } = this.#held.shift()!
      const heard = words(chunk.text)
      const played = new Set(this.#played.filter(line => line.end >= chunk.start - ECHO_MARGIN && line.start <= chunk.end + ECHO_MARGIN).flatMap(line => line.words))
      const share = heard.length === 0 ? 0 : heard.filter(word => played.has(word)).length / heard.length
      const microphone = this.#envelopes.get("microphone"), system = this.#envelopes.get("system")
      // A microphone the client already cancels the computer's sound from carries the person over a playing video, whose
      // loudness can follow the video's by chance: two of their sentences were dropped at r 0.61 and 0.78 (desktop
      // 2026-09-23). Loudness then is no evidence; the computer's own words at the same moment still are.
      const r = this.#options.echoCancelled === true || microphone === undefined || system === undefined ? 0 : echoScore(microphone, system, chunk.start, chunk.end)
      const echo = share >= ECHO_SHARE || r >= ECHO_CORRELATION
      if (this.#judged.length < 64) this.#judged.push({ at: Math.round(chunk.start / SPEECH_RATE * 10) / 10, r: Math.round(r * 100) / 100, words: Math.round(share * 100) / 100, echo })
      if (echo) { this.#echoes++; continue }
      this.#append(this.#callPrior(chunk))
    }
  }

  /** While the computer plays a call, the microphone is mostly the person on it: their side of the call goes through
   * the loopback, so a voice at the microphone is theirs more often than a room's would be. The prior moves Cloud's
   * belief in log-odds and the label follows; the move is kept beside the evidence, so a recording stays auditable. */
  #callPrior(chunk: Extract<CaptureChunk, { kind: "utterance" }>): CaptureChunk {
    const owner = chunk.owner as Record<string, Json> | undefined
    const probability = owner?.["probability"]
    const call = this.#played.some(line => line.end >= chunk.start - CALL_NEARBY && line.start <= chunk.end + CALL_NEARBY)
    if (!call || owner === undefined || typeof probability !== "number" || probability <= 0 || probability >= 1) return chunk
    const moved = 1 / (1 + Math.exp(-(Math.log(probability / (1 - probability)) + Math.log(CALL_PRIOR / (1 - CALL_PRIOR)))))
    return { ...chunk, owner: { ...owner, label: moved >= 0.8 ? "owner" : moved <= 0.2 ? "other" : "unknown", probability: moved, prior: CALL_PRIOR } }
  }

  /** Chunks go in one after another under the capture's own sequence; one the record refuses is logged, and the
   * sequence moves on so the next words still land. */
  #append(chunk: CaptureChunk): void {
    this.#chain = this.#chain.then(async () => {
      const sequence = this.#sequence++
      try { await this.#recordings.append(this.id, sequence, chunk as unknown as Json) }
      catch (error) { this.#logger?.warn("recording.append", { recording: this.id, sequence, error: error instanceof Error ? error.message : String(error) }) }
    })
  }

  #settledLanes(): void {
    if ([...this.#lanes.values()].every(lane => lane.finished)) { this.#finished = true; this.#resolveFlushed() }
  }

  #fail(error: Error): void {
    if (this.#finished) return
    this.#finished = true
    this.#failure = error
    for (const lane of this.#lanes.values()) lane.finished = true
    this.#resolveFlushed()
    if (this.#ending === undefined) void this.#end(error).catch(() => undefined)
  }

  close(): Promise<boolean> { return this.#end() }

  #end(error?: Error): Promise<boolean> {
    if (this.#ending !== undefined) return this.#ending
    this.#ending = (async () => {
      clearTimeout(this.#timer)
      if (!this.#finished) {
        for (const lane of this.#lanes.values()) lane.close()
        let late = false
        const timeout = setTimeout(() => { late = true; this.#resolveFlushed() }, FLUSH_MS)
        timeout.unref()
        await this.#flushed
        clearTimeout(timeout)
        this.#finished = true
        if (late) for (const lane of this.#lanes.values()) lane.abandon()
      }
      await Promise.all([...this.#lanes.values()].map(lane => lane.reopening))
      for (const keeping of this.#keepings.values()) keeping.close()
      clearTimeout(this.#judge)
      this.#release(true)
      if (this.#judged.length > 0) this.#logger?.info("recording.echoes", { recording: this.id, dropped: this.#echoes, judged: this.#judged })
      await this.#chain
      try {
        await this.#recordings.close(this.id, undefined, undefined, this.#utcNow())
      } catch (cause) { this.#logger?.warn("recording.close", { recording: this.id, error: cause instanceof Error ? cause.message : String(cause) }) }
      this.#lifecycle.released()
      const cause = error ?? this.#failure
      try { this.#options.onEvent({ kind: "end", ...(cause === undefined ? {} : { error: cause }) }) } catch { /* An ended observer cannot retain the capture. */ }
      return true
    })()
    return this.#ending
  }
}
