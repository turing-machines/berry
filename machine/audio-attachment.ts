import type {Clock} from './control/clock.ts'
import type {Json} from './memory/value.ts'

// Decoded playout may include engine concealment. Position is measured within
// one format epoch, never original capture or RTP time. Sequence includes drops.
export type AudioFrame = Readonly<{
  track: 'audio'; sequence: number; epoch: number; position: number; receivedAt: number
  format: Readonly<{encoding: 'pcm_s16le'; sampleRate: number; channels: number}>
  samples: Int16Array
}>
export type AudioWriteReceipt = Readonly<{status: 'accepted' | 'full' | 'stale' | 'closed'; generation: number}>
export interface AudioIO {
  readonly done: Promise<void>
  readonly generation: number
  receive(signal: AbortSignal): Promise<AudioFrame | undefined>
  // One 10 ms mono 48 kHz PCM16 frame. Acceptance is only local queue admission.
  write(samples: Int16Array, generation: number): AudioWriteReceipt
  // The output owner supplies pacing through bounded queue credits. Waiting
  // neither submits a frame nor reserves capacity for another producer.
  writable(generation: number, signal: AbortSignal): Promise<void>
  // Join local queue release, not remote playback or physical device drain.
  drain(generation: number, signal: AbortSignal): Promise<void>
  cut(): Promise<Readonly<{generation: number}>>
}
export type CapturedAudio = Readonly<{frames: readonly AudioFrame[]; complete: boolean; reason: string | null}>
export type AudioAttachmentScope = Readonly<{invocation: string; sender: string; source: string; milliseconds: number}>
export type AudioAttachments = (scope: AudioAttachmentScope, signal: AbortSignal) => Promise<AudioAttachment>

// An exclusive, bounded lease over an existing use. This object owns the input
// window, output conversion and fencing, never a transport or a second clock.
export class AudioAttachment {
  readonly scope: AudioAttachmentScope
  readonly signal: AbortSignal
  readonly #io: AudioIO
  readonly #clock: Clock
  readonly #lifetime = new AbortController()
  readonly #release: () => void
  #generation: number
  #captured = false
  #input = 0
  #output = 0
  #padding = 0
  #playing = false
  #buffer: Int16Array | undefined
  #head = 0
  #queued = 0
  #peak = 0
  #written = 0
  #read = 0
  #discarded = 0
  #boundaries: number[] = []
  #cutting: Promise<void> | undefined
  #interruptions = 0
  #finished = false
  #pump: Promise<void> | undefined
  #wake = Promise.withResolvers<void>()
  #outputError: Error | undefined
  readonly #outputFailed = Promise.withResolvers<void>()
  #cut: 'not-requested' | 'confirmed' | 'unconfirmed' = 'not-requested'
  #closed: Promise<void> | undefined
  constructor(scope: AudioAttachmentScope, io: AudioIO, clock: Clock, signal: AbortSignal, release: () => void) {
    if (!Number.isSafeInteger(scope.milliseconds) || scope.milliseconds < 10 || scope.milliseconds > 1800000 || scope.milliseconds % 10)
      throw new Error('Audio input requires 10 to 1800000 milliseconds in 10 ms frames; the selected model profile may impose a smaller allowance')
    this.scope = Object.freeze({...scope}); this.#io = io; this.#clock = clock; this.#release = release
    this.#generation = io.generation
    this.signal = AbortSignal.any([signal, this.#lifetime.signal])
    void io.done.then(() => this.#lifetime.abort(new Error('Attached audio use ended')),
      () => this.#lifetime.abort(new Error('Attached audio use was lost')))
  }
  async capture(consume?: (frame: AudioFrame) => Promise<void>, cancel?: AbortSignal, retainFrames = true): Promise<CapturedAudio> {
    if (this.#captured) throw new Error('This attachment already consumed its input window')
    if (!retainFrames && !consume) throw new Error('Incremental retention requires a consumer owning each accepted original frame')
    this.#captured = true
    const frames: AudioFrame[] = [], deadline = new AbortController(), timerStop = new AbortController()
    const signal = AbortSignal.any([this.signal, deadline.signal, ...(cancel ? [cancel] : [])])
    const timer = this.#clock.wait(this.scope.milliseconds + 2000, timerStop.signal).then(() => deadline.abort(), () => {})
    let previous: AudioFrame | undefined
    try {
      while (this.#input < this.scope.milliseconds * 48) {
        signal.throwIfAborted()
        const frame = await this.#io.receive(signal)
        if (!frame) return {frames, complete: false, reason: 'source-ended'}
        // Keep the original packet before rejecting its format or continuity.
        frames.push(frame)
        if (frame.format.encoding !== 'pcm_s16le' || frame.format.sampleRate !== 48000 || frame.format.channels !== 1 || frame.samples.length !== 480)
          return {frames, complete: false, reason: 'unsupported-source-format'}
        this.#input += frame.samples.length
        if (previous && (frame.sequence !== previous.sequence + 1 || frame.epoch !== previous.epoch || frame.position !== previous.position + previous.samples.length))
          return {frames, complete: false, reason: 'source-gap-or-format-change'}
        previous = frame
        signal.throwIfAborted()
        await consume?.(frame)
        // A long-running consumer owns incremental retention. Keep only its
        // unaccepted/offending tail here, instead of a second whole recording.
        if (!retainFrames) frames.pop()
      }
      return {frames, complete: true, reason: null}
    } catch {return {frames, complete: false, reason: signal.aborted ? 'input-cancelled-or-expired' : 'input-delivery-failed'}}
    finally {timerStop.abort(); await timer}
  }
  async play(samples: Int16Array): Promise<void> {
    if (this.#pump || this.#playing || this.#closed || samples.length > 1048576) throw new Error('Audio output is busy, closed or exceeds its sample allowance')
    this.#playing = true
    try {
      // Bounded 24 -> 48 kHz linear interpolation. Preserve provider bytes
      // separately; these frames are a delivery conversion, not original PCM.
      for (let offset = 0; offset < samples.length * 2; offset += 480) {
        this.signal.throwIfAborted()
        await this.#io.writable(this.#generation, this.signal)
        this.signal.throwIfAborted()
        const frame = new Int16Array(480), count = Math.min(480, samples.length * 2 - offset)
        for (let j = 0; j < count; j++) {
          const position = offset + j, i = Math.floor(position / 2)
          frame[j] = position % 2 ? Math.round((samples[i]! + samples[Math.min(i + 1, samples.length - 1)]!) / 2) : samples[i]!
        }
        const receipt = this.#io.write(frame, this.#generation)
        if (receipt.status !== 'accepted') throw new Error('Audio output refused: ' + receipt.status)
        this.#output += count; this.#padding += 480 - count
      }
      await this.#io.drain(this.#generation, this.signal)
    } finally {this.#playing = false}
  }
  // Provider event processing never waits for the audio clock. A single bounded
  // ring retains unplayed samples; overflow is terminal, never silent dropping.
  startOutput(maxSamples: number): void {
    if (this.#buffer || this.#playing || this.#closed || !Number.isSafeInteger(maxSamples) || maxSamples < 241 || maxSamples > 1048576)
      throw new Error('Invalid or already opened streaming output allowance')
    this.#buffer = new Int16Array(maxSamples)
    this.#pump = this.#render().catch(error => this.#failOutput(error instanceof Error ? error : new Error('Audio output failed')))
  }
  get outputFailed(): Promise<void> {return this.#outputFailed.promise}
  write(samples: Int16Array): void {
    if (!this.#buffer || this.#finished || this.#closed) throw new Error('Streaming audio output is not open')
    if (this.#outputError) return
    if (samples.length > this.#buffer.length - this.#queued) {this.#failOutput(new Error('Audio output buffer exhausted')); return}
    for (let i = 0; i < samples.length; i++) this.#buffer[(this.#head + this.#queued + i) % this.#buffer.length] = samples[i]!
    this.#queued += samples.length; this.#peak = Math.max(this.#peak, this.#queued)
    this.#written += samples.length
    this.#wake.resolve()
  }
  flushOutput(): void {
    if (this.#boundaries.at(-1) !== this.#written && this.#written > this.#read) this.#boundaries.push(this.#written)
    if (this.#boundaries.length > 64) this.#failOutput(new Error('Audio output boundary allowance exhausted'))
    this.#wake.resolve()
  }
  async interruptOutput(): Promise<Json> {
    if (this.#closed || !this.#buffer) throw new Error('Streaming audio output is not open')
    this.#discarded += this.#queued; this.#queued = 0; this.#head = 0; this.#read = this.#written; this.#boundaries = []
    this.#interruptions++
    this.#cutting ??= this.#io.cut().then(receipt => {this.#generation = receipt.generation}, error => {
      this.#failOutput(new Error('Audio interruption cut was not confirmed')); throw error
    }).finally(() => {this.#cutting = undefined; this.#wake.resolve()})
    await this.#cutting
    return this.observation()
  }
  async finishOutput(): Promise<void> {
    this.#finished = true; this.#wake.resolve()
    await this.#pump
    if (this.#outputError) throw this.#outputError
  }
  #failOutput(error: Error): void {
    this.#outputError ??= error
    this.#outputFailed.resolve(); this.#wake.resolve()
  }
  async #render(): Promise<void> {
    for (;;) {
      this.signal.throwIfAborted()
      if (this.#cutting) {await this.#cutting; continue}
      if (this.#outputError) return
      if (!this.#queued && this.#finished) {await this.#io.drain(this.#generation, this.signal); return}
      while (this.#boundaries[0] !== undefined && this.#boundaries[0] <= this.#read) this.#boundaries.shift()
      const available = Math.min(this.#queued, (this.#boundaries[0] ?? Infinity) - this.#read)
      const ended = this.#finished || this.#boundaries[0] !== undefined
      if (!this.#queued || !ended && available < 241) {
        const wake = this.#wake
        const stop = () => wake.resolve()
        this.signal.addEventListener('abort', stop, {once: true})
        try {await wake.promise} finally {this.signal.removeEventListener('abort', stop)}
        if (this.#wake === wake) this.#wake = Promise.withResolvers<void>()
        continue
      }
      const generation = this.#generation
      await this.#io.writable(generation, this.signal)
      this.signal.throwIfAborted()
      if (this.#outputError) return
      // Interruption can clear this ring while output credits are pending.
      // Re-evaluate the new generation before copying or submitting any frame.
      if (this.#cutting || generation !== this.#generation) continue
      const count = Math.min(240, available), frame = new Int16Array(480), buffer = this.#buffer!
      for (let i = 0; i < count; i++) {
        const sample = buffer[(this.#head + i) % buffer.length]!
        const next = buffer[(this.#head + Math.min(i + 1, available - 1)) % buffer.length]!
        frame[i * 2] = sample; frame[i * 2 + 1] = Math.round((sample + next) / 2)
      }
      const receipt = this.#io.write(frame, this.#generation)
      if (receipt.status !== 'accepted') throw new Error('Audio output refused: ' + receipt.status)
      this.#head = (this.#head + count) % buffer.length; this.#queued -= count
      this.#read += count
      this.#output += count * 2; this.#padding += 480 - count * 2
    }
  }
  observation(): Json {return {scope: this.scope, input_samples: this.#input, output_samples_accepted: this.#output,
    padded_samples: this.#padding, conversion: 'linear-24000-to-48000', output_generation: this.#generation,
    remote_playback: 'unobserved', closed: this.#closed !== undefined, native_cut: this.#cut,
    ...(this.#buffer ? {output_buffer_samples: this.#buffer.length, output_peak_samples: this.#peak,
      output_pending_samples: this.#queued, output_discarded_samples: this.#discarded, interruptions: this.#interruptions,
      output_error: this.#outputError?.message ?? null} : {})}}
  close(): Promise<void> {
    if (this.#closed) return this.#closed
    this.#closed = Promise.resolve().then(async () => {
      await this.#pump
      try {await this.#io.cut(); this.#cut = 'confirmed'}
      catch {this.#cut = 'unconfirmed'}
      finally {this.#release()}
    })
    this.#lifetime.abort(new Error('Audio attachment released'))
    this.#wake.resolve()
    return this.#closed
  }
}
