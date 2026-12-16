import type {AudioFrame, CapturedAudio} from '../audio/frame.ts'
import {audioWire} from '../audio/pcm.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import type {Value} from '../../runtime/memory/value.ts'

export type AudioWriteReceipt = Readonly<{status: 'accepted' | 'full' | 'stale' | 'closed'; generation: number}>
export interface AudioIO {
  readonly generation: number
  receive(signal: AbortSignal): Promise<AudioFrame | undefined>
  // The input window ends independently of output draining.
  releaseInput(): void
  // One 10 ms mono 24 kHz PCM16 frame. Acceptance is only queue admission.
  write(samples: Int16Array, generation: number): AudioWriteReceipt
  // The output owner supplies pacing through bounded queue credits. Waiting
  // neither submits a frame nor reserves capacity for another producer.
  writable(generation: number, signal: AbortSignal): Promise<void>
  // Join local queue release, not remote playback or physical device drain.
  drain(generation: number, signal: AbortSignal): Promise<void>
  cut(): Promise<Readonly<{generation: number}>>
}
export type AudioAttachmentScope = Readonly<{invocation: string; sender: string; source: string; milliseconds: number}>

// An exclusive, bounded lease over an existing use. This object owns the input
// window, output buffering and fencing, never a transport or a second clock.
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
    if (!Number.isSafeInteger(scope.milliseconds) || scope.milliseconds < audioWire.frameMs || scope.milliseconds > 1800000 || scope.milliseconds % audioWire.frameMs)
      throw new Error('Audio input requires 10 to 1800000 milliseconds in 10 ms frames; the selected model profile may impose a smaller allowance')
    this.scope = Object.freeze({...scope}); this.#io = io; this.#clock = clock; this.#release = release
    this.#generation = io.generation
    // The lender supplies its live signal. Promise callbacks on a longer-lived
    // transport would retain each released attachment and its output buffer.
    this.signal = AbortSignal.any([signal, this.#lifetime.signal])
  }
  get #queued(): number {return this.#written - this.#read}
  async capture(consume?: (frame: AudioFrame) => Promise<void>, cancel?: AbortSignal, retainFrames = true): Promise<CapturedAudio> {
    if (this.#captured) throw new Error('This attachment already consumed its input window')
    if (!retainFrames && !consume) throw new Error('Incremental retention requires a consumer owning each accepted original frame')
    this.#captured = true
    const frames: AudioFrame[] = [], deadline = new AbortController(), timerStop = new AbortController()
    const signal = AbortSignal.any([this.signal, deadline.signal, ...(cancel ? [cancel] : [])])
    const timer = this.#clock.wait(this.scope.milliseconds + 2000, timerStop.signal).then(() => deadline.abort(), () => {})
    let previous: AudioFrame | undefined
    try {
      while (this.#input < this.scope.milliseconds * audioWire.inputRate / 1000) {
        signal.throwIfAborted()
        const frame = await this.#io.receive(signal)
        if (!frame) return {frames, complete: false, reason: 'source-ended'}
        // Keep the original packet before rejecting its format or continuity.
        frames.push(frame)
        if (frame.format.encoding !== 'pcm_s16le' || frame.format.sampleRate !== audioWire.inputRate || frame.format.channels !== 1 || frame.samples.length !== audioWire.inputSamples)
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
    finally {timerStop.abort(); this.#io.releaseInput(); await timer}
  }
  async play(samples: Int16Array): Promise<void> {
    if (this.#pump || this.#playing || this.#closed || samples.length > 1048576) throw new Error('Audio output is busy, closed or exceeds its sample allowance')
    this.#playing = true
    try {
      for (let offset = 0; offset < samples.length; offset += audioWire.outputSamples) {
        this.signal.throwIfAborted()
        await this.#io.writable(this.#generation, this.signal)
        this.signal.throwIfAborted()
        const frame = new Int16Array(audioWire.outputSamples), count = Math.min(audioWire.outputSamples, samples.length - offset)
        frame.set(samples.subarray(offset, offset + count))
        const receipt = this.#io.write(frame, this.#generation)
        if (receipt.status !== 'accepted') throw new Error('Audio output refused: ' + receipt.status)
        this.#output += count; this.#padding += audioWire.outputSamples - count
      }
      await this.#io.drain(this.#generation, this.signal)
    } finally {this.#playing = false}
  }
  // Provider event processing never waits for the audio clock. A single bounded
  // ring retains unplayed samples; overflow is terminal, never silent dropping.
  startOutput(maxSamples: number): void {
    if (this.#buffer || this.#playing || this.#closed || !Number.isSafeInteger(maxSamples) || maxSamples < audioWire.outputSamples || maxSamples > 1048576)
      throw new Error('Invalid or already opened streaming output allowance')
    this.#buffer = new Int16Array(maxSamples)
    this.#pump = this.#render().catch(error => this.#failOutput(error instanceof Error ? error : new Error('Audio output failed')))
  }
  get outputFailed(): Promise<void> {return this.#outputFailed.promise}
  write(samples: Int16Array): void {
    if (!this.#buffer || this.#finished || this.#closed) throw new Error('Streaming audio output is not open')
    if (this.#outputError) return
    if (samples.length > this.#buffer.length - this.#queued) {this.#failOutput(new Error('Audio output buffer exhausted')); return}
    for (let i = 0; i < samples.length; i++) this.#buffer[(this.#written + i) % this.#buffer.length] = samples[i]!
    this.#written += samples.length; this.#peak = Math.max(this.#peak, this.#queued)
    this.#wake.resolve()
  }
  flushOutput(): void {
    if (this.#boundaries.at(-1) !== this.#written && this.#written > this.#read) this.#boundaries.push(this.#written)
    if (this.#boundaries.length > 64) this.#failOutput(new Error('Audio output boundary allowance exhausted'))
    this.#wake.resolve()
  }
  async interruptOutput(): Promise<Value> {
    if (this.#closed || !this.#buffer) throw new Error('Streaming audio output is not open')
    this.#discarded += this.#queued; this.#read = this.#written; this.#boundaries = []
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
      if (!this.#queued || !ended && available < audioWire.outputSamples) {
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
      const count = Math.min(audioWire.outputSamples, available), frame = new Int16Array(audioWire.outputSamples), buffer = this.#buffer!
      for (let i = 0; i < count; i++) frame[i] = buffer[(this.#read + i) % buffer.length]!
      const receipt = this.#io.write(frame, this.#generation)
      if (receipt.status !== 'accepted') throw new Error('Audio output refused: ' + receipt.status)
      this.#read += count
      this.#output += count; this.#padding += audioWire.outputSamples - count
    }
  }
  observation(): Value {return {scope: this.scope, input_samples: this.#input, output_samples_accepted: this.#output,
    padded_samples: this.#padding, output_sample_rate: audioWire.outputRate, output_generation: this.#generation,
    remote_playback: 'unobserved', closed: this.#closed !== undefined, output_cut: this.#cut,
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
