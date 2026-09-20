import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { World } from "../world/world.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import type { Address } from "../memory/address.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { SPEECH_RATE, type SpeechEvent, type SpeechStream, type SpeechStreams } from "../world/audio.ts"
import type { AudioRates } from "../world/media.ts"
import type { Recording, RecordingOptions } from "../world/recording.ts"
import type { Recordings } from "../world/recordings.ts"
import { MediaSessions, type MediaSessionLifecycle } from "./media-sessions.ts"

/** The source a captured recording names in its metadata; the model's own recordings name what they like. */
export const CAPTURE_SOURCE = "microphone"
/** One chunk of a captured recording: the caller's settled words with their span on the capture's sample clock,
 * or a span the stream heard but could not carry. Sequence numbers are contiguous, so a gap is never silence.
 * Model identities are bare hex digests here: in a retained value a `sha256:` spelling is a graph reference. */
export type CaptureChunk =
  | Readonly<{ kind: "utterance"; start: number; end: number; text: string; model: string; owner?: Json }>
  | Readonly<{ kind: "gap"; start: number; end: number; reason: string }>
const digest = (identity: string): string => identity.replace(/^sha256:/, "")

/** Owns the live capture behind a passive recording. The road's sound goes to the speech stream, every settled
 * utterance is appended as one chunk of the one open recording, and the recording closes when the capture ends,
 * by the person's stop or by the loss of the road. The manifest on the root line is the only durable state; a
 * capture whose process is gone leaves a recording that recovery closes, since nothing captures it any more. */
export class Recorders extends MediaSessions<BoundRecording, RecordingOptions> {
  readonly #recordings: Recordings
  readonly #speech: SpeechStreams | undefined
  readonly #read: (address: Address) => Block | undefined
  readonly #utcNow: () => string
  readonly #logger: Logger | undefined
  readonly #routine: Address | undefined
  readonly #memory: Memory
  readonly #world: World
  protected readonly refusal = "recording is unavailable in this composition"
  protected readonly noun = "recording"
  protected readonly maxDurationMs = 8 * 60 * 60_000
  protected readonly durationWords = "recording duration must be between 1 ms and 8 hours"

  constructor(recordings: Recordings, speech: SpeechStreams | undefined, memory: Memory, world: World, utcNow: () => string, logger?: Logger, routine?: Address) {
    super()
    this.#recordings = recordings
    this.#speech = speech
    this.#memory = memory
    this.#world = world
    this.#read = address => memory.get(address)
    this.#utcNow = utcNow
    this.#logger = logger
    this.#routine = routine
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
    const recording = new BoundRecording(this.#recordings, id, options, this.#utcNow, lifecycle, this.#logger)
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
    const block = this.#read(address)
    if (block === undefined) return undefined
    try { const value = decodeJson(block.data()); return isJsonObject(value) ? value : undefined } catch { return undefined }
  }
}

/** A stop flushes the stream before the recording closes, so the last words are chunks and not a loss. */
const FLUSH_MS = 35_000

class BoundRecording implements Recording {
  readonly id: string
  readonly ready: Promise<AudioRates>
  readonly #recordings: Recordings
  readonly #options: RecordingOptions
  readonly #utcNow: () => string
  readonly #lifecycle: MediaSessionLifecycle
  readonly #logger: Logger | undefined
  readonly #timer: ReturnType<typeof setTimeout> | undefined
  #resolveReady!: (rates: AudioRates) => void
  #rejectReady!: (error: Error) => void
  #resolveFlushed!: () => void
  readonly #flushed: Promise<void>
  #stream: SpeechStream | undefined
  #sequence = 0
  #chain = Promise.resolve()
  #ending: Promise<boolean> | undefined
  #streamEnded = false

  constructor(recordings: Recordings, id: string, options: RecordingOptions, utcNow: () => string, lifecycle: MediaSessionLifecycle, logger: Logger | undefined) {
    this.#recordings = recordings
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
    try {
      // Owner evidence is always asked for; a Cloud that has none says so beside the words.
      this.#stream = await speech.open({ owner: true, onEvent: event => this.#event(event), ...(this.#options.maxDurationMs === undefined ? {} : { maxDurationMs: this.#options.maxDurationMs }) })
      this.#resolveReady({ input: SPEECH_RATE, output: SPEECH_RATE })
    } catch (error) {
      clearTimeout(this.#timer)
      this.#rejectReady(error instanceof Error ? error : new Error("speech stream failed to open"))
      throw error
    }
  }

  input(pcm16: Uint8Array): void {
    if (this.#ending !== undefined || this.#streamEnded) throw new Error("recording is closed")
    if (this.#stream === undefined) throw new Error("recording is not ready")
    this.#stream.input(pcm16)
  }

  #event(event: SpeechEvent): void {
    if (event.kind === "utterance") {
      const { start, end, text, model, owner } = event.utterance
      // Sound the recognizer heard nothing in, a residue of echo or noise, is no chunk: nothing was said.
      if (text.trim() === "") return
      const evidence = owner === undefined ? undefined : { ...owner, ...("model" in owner && owner.model !== undefined ? { model: digest(owner.model) } : {}) }
      this.#append({ kind: "utterance", start, end, text, model: digest(model), ...(evidence === undefined ? {} : { owner: evidence as unknown as Json }) })
    } else if (event.kind === "dropped") {
      this.#append({ kind: "gap", start: event.start, end: event.end, reason: event.reason })
    }
    else {
      this.#streamEnded = true
      this.#resolveFlushed()
      if (this.#ending === undefined) void this.#end(event.error).catch(() => undefined)
    }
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

  close(): Promise<boolean> { return this.#end() }

  #end(error?: Error): Promise<boolean> {
    if (this.#ending !== undefined) return this.#ending
    this.#ending = (async () => {
      clearTimeout(this.#timer)
      if (!this.#streamEnded) {
        this.#stream?.close()
        const timeout = setTimeout(this.#resolveFlushed, FLUSH_MS)
        timeout.unref()
        await this.#flushed
        clearTimeout(timeout)
      }
      await this.#chain
      try {
        await this.#recordings.close(this.id, undefined, undefined, this.#utcNow())
      } catch (cause) { this.#logger?.warn("recording.close", { recording: this.id, error: cause instanceof Error ? cause.message : String(cause) }) }
      this.#lifecycle.released()
      try { this.#options.onEvent({ kind: "end", ...(error === undefined ? {} : { error }) }) } catch { /* An ended observer cannot retain the capture. */ }
      return true
    })()
    return this.#ending
  }
}
