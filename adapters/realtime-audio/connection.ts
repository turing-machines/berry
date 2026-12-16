import {AudioAttachment, type AudioAttachmentScope, type AudioWriteReceipt} from './attachment.ts'
import type {AudioFrame} from '../audio/frame.ts'
import type {Duplex} from './duplex.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import {audioWire, decodeAudio, encodeAudio} from '../audio/pcm.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {interrupted} from '../../utils/promise.ts'

export class AudioConnection {
  readonly deadline: number
  readonly done: Promise<void>
  readonly #ready = Promise.withResolvers<void>()
  readonly ready = this.#ready.promise
  readonly #closing = Promise.withResolvers<void>()
  readonly closing = this.#closing.promise
  readonly #finished = Promise.withResolvers<void>()
  readonly #stop = new AbortController()
  readonly #clock: Clock
  readonly #input: AudioFrame[] = []
  #wire: Duplex | undefined
  #attached = false
  #generation = 0
  #credits = audioWire.credits
  #sequence = 0
  #position = 0
  #inputSequence = 0
  #inputPosition = 0
  #inputOpen = false
  #startedAt: number | undefined
  #endedAt: number | undefined
  #received = 0
  #receiving = false
  #sent = 0
  #unusedInput = 0
  #releasedInput = 0
  #wake = Promise.withResolvers<void>()
  #cut: {generation: number; receipt: ReturnType<typeof Promise.withResolvers<void>>} | undefined
  #failure: string | undefined
  #pump: Promise<void> | undefined
  readonly #deadline: Promise<void>
  constructor(seconds: number, clock: Clock, signal: AbortSignal) {
    this.#clock = clock
    this.deadline = clock.now() + seconds * 1000
    this.done = this.#finished.promise
    void this.done.catch(() => {})
    void this.ready.catch(() => {})
    if (signal.aborted) this.#stop.abort(signal.reason)
    else signal.addEventListener('abort', () => {void this.close()}, {once: true, signal: this.#stop.signal})
    this.#deadline = clock.wait(Math.max(0, this.deadline - clock.now()), this.#stop.signal).then(() => {void this.close()}, () => {})
    if (this.#stop.signal.aborted) void this.close()
  }
  get generation() {return this.#generation}
  async connect(channel: Duplex, signal: AbortSignal): Promise<void> {
    if (this.#wire || this.#stop.signal.aborted) throw new Error('Audio use is already connected or closed')
    this.#wire = channel
    const lifetime = AbortSignal.any([signal, channel.signal, this.#stop.signal])
    channel.send(JSON.stringify({type: 'ready', protocol: audioWire.protocol, inputRate: audioWire.inputRate,
      outputRate: audioWire.outputRate, credits: audioWire.credits}))
    this.#wake.resolve()
    this.#pump = this.#read(channel, lifetime).catch(error => {
      if (!this.#stop.signal.aborted) this.#failure = error instanceof Error ? error.message : 'Audio transport failed'
    }).finally(() => {this.#stop.abort(); this.#wake.resolve()})
    await this.#pump
    await this.close()
  }
  async #read(channel: Duplex, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const data = await channel.receive(AbortSignal.any([signal, AbortSignal.timeout(this.#received ? audioWire.idleMs : audioWire.setupMs)]))
      if (typeof data === 'string') {
        const value: unknown = JSON.parse(data)
        if (!isObject(value)) throw new Error('Invalid audio control')
        if (hasKeys(value, ['type']) && value.type === 'close') {this.#endedAt ??= this.#clock.now(); this.#closing.resolve(); continue}
        if (hasKeys(value, ['type', 'generation', 'frames']) && value.type === 'credit'
          && Number.isSafeInteger(value.frames) && Number(value.frames) > 0 && Number(value.frames) <= audioWire.credits) {
          if (!Number.isSafeInteger(value.generation) || Number(value.generation) < 0 || Number(value.generation) > this.#generation)
            throw new Error('Invalid output generation')
          if (value.generation !== this.#generation) continue
          if (this.#cut || this.#credits + Number(value.frames) > audioWire.credits) throw new Error('Invalid output credit')
          this.#credits += Number(value.frames)
          this.#wake.resolve()
        } else if (hasKeys(value, ['type', 'generation']) && value.type === 'cut'
          && this.#cut && value.generation === this.#cut.generation) {
          this.#credits = audioWire.credits
          this.#cut.receipt.resolve(); this.#cut = undefined
          this.#wake.resolve()
        } else throw new Error('Unexpected audio control')
        continue
      }
      const decoded = decodeAudio(data, audioWire.inputSamples)
      if (decoded.generation !== 0 || decoded.sequence !== this.#inputSequence++ || decoded.position !== this.#inputPosition)
        throw new Error('Audio capture has a gap or a changed format')
      this.#inputPosition += decoded.samples.length
      this.#received++
      this.#ready.resolve()
      if (this.#inputOpen) {
        if (this.#input.length >= audioWire.credits) throw new Error('Audio capture queue exhausted')
        this.#input.push({track: 'audio', epoch: 0, sequence: decoded.sequence, position: decoded.position,
          receivedAt: this.#clock.now(), samples: decoded.samples,
          format: {encoding: 'pcm_s16le', sampleRate: audioWire.inputRate, channels: 1}})
        this.#wake.resolve()
      } else {
        this.#unusedInput++
        this.#creditInput()
      }
    }
  }
  #creditInput(frames = 1) {this.#wire!.send(JSON.stringify({type: 'credit', frames}))}
  attach(scope: AudioAttachmentScope, signal: AbortSignal): AudioAttachment {
    this.#stop.signal.throwIfAborted()
    signal.throwIfAborted()
    if (this.#attached || !this.#wire) throw new Error('Audio is unconnected or already attached')
    const owner = this
    const attachment = new AudioAttachment(scope, {get generation() {return owner.generation},
      receive: signal => this.#receive(signal), releaseInput: () => this.#releaseInput(),
      write: (samples, generation) => this.#write(samples, generation),
      writable: (generation, signal) => this.#writable(generation, signal), drain: (generation, signal) => this.#drain(generation, signal),
      cut: () => this.cut()}, this.#clock, AbortSignal.any([signal, this.#stop.signal]), () => {
      this.#attached = false
      this.#releaseInput()
    })
    this.#attached = true
    return attachment
  }
  #releaseInput() {
    this.#inputOpen = false
    if (this.#input.length && !this.#stop.signal.aborted) {
      this.#releasedInput += this.#input.length
      this.#creditInput(this.#input.length)
    }
    this.#input.length = 0
  }
  async #changed(signal: AbortSignal): Promise<void> {
    const stop = AbortSignal.any([signal, this.#stop.signal])
    stop.throwIfAborted()
    const wake = this.#wake
    await interrupted(wake.promise, stop)
    if (this.#wake === wake) this.#wake = Promise.withResolvers<void>()
  }
  async #receive(signal: AbortSignal): Promise<AudioFrame | undefined> {
    if (this.#receiving) throw new Error('Audio capture already has a reader')
    signal.throwIfAborted()
    this.#stop.signal.throwIfAborted()
    if (!this.#inputOpen) {
      // Attachment admission may precede provider setup. Capture starts only
      // when the consumer can actually accept the next microphone frame.
      this.#inputOpen = true
      this.#startedAt ??= this.#clock.now()
      this.#wire!.send(JSON.stringify({type: 'listening', startedAt: this.#startedAt}))
    }
    this.#receiving = true
    try {
      while (!this.#input.length && !this.#stop.signal.aborted) await this.#changed(signal)
      signal.throwIfAborted()
      if (this.#stop.signal.aborted) return undefined
      const frame = this.#input.shift()!
      if (this.#clock.now() - frame.receivedAt > audioWire.credits * audioWire.frameMs) throw new Error('Audio capture became stale')
      this.#creditInput()
      return frame
    } catch (error) {
      if (this.#stop.signal.aborted && !signal.aborted) return undefined
      throw error
    } finally {this.#receiving = false}
  }
  #write(samples: Int16Array, generation: number): AudioWriteReceipt {
    const status = this.#stop.signal.aborted ? 'closed' : generation !== this.#generation ? 'stale'
      : !this.#wire || this.#cut || !this.#credits ? 'full' : 'accepted'
    if (status === 'accepted') {
      if (samples.length !== audioWire.outputSamples) throw new Error('Output requires one 24 kHz PCM frame')
      this.#wire!.send(encodeAudio(samples, generation, this.#sequence++, this.#position))
      this.#position += samples.length; this.#credits--; this.#sent++
    }
    return {status, generation: this.#generation}
  }
  async #writable(generation: number, signal: AbortSignal): Promise<void> {
    while (generation === this.#generation && (!this.#wire || this.#cut || !this.#credits)) await this.#changed(signal)
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
  }
  async #drain(generation: number, signal: AbortSignal): Promise<void> {
    while (generation === this.#generation && this.#credits !== audioWire.credits) await this.#changed(signal)
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
  }
  async cut(): Promise<Readonly<{generation: number}>> {
    this.#stop.signal.throwIfAborted()
    if (this.#cut) {await this.#cut.receipt.promise; return {generation: this.#generation}}
    const generation = ++this.#generation
    if (!this.#wire) return {generation}
    const receipt = Promise.withResolvers<void>()
    this.#cut = {generation, receipt}
    this.#wire.send(JSON.stringify({type: 'cut', generation}))
    this.#wake.resolve()
    const timeout = AbortSignal.any([this.#stop.signal, AbortSignal.timeout(audioWire.idleMs)])
    let abort = () => {}
    try {
      abort = () => receipt.reject(new Error('Audio cut was not confirmed'))
      timeout.addEventListener('abort', abort, {once: true})
      if (timeout.aborted) abort()
      await receipt.promise
    } catch (error) {
      this.#failure ??= 'Audio cut was not confirmed'
      void this.close()
      throw error
    } finally {timeout.removeEventListener('abort', abort)}
    return {generation}
  }
  async close(): Promise<void> {
    this.#endedAt ??= this.#clock.now()
    this.#stop.abort(); this.#wake.resolve()
    this.#wire?.close(this.#failure ? new Error(this.#failure) : undefined)
    this.#input.length = 0
    await this.#deadline
    await this.#pump
    if (this.#failure) this.#finished.reject(new Error(this.#failure))
    else this.#finished.resolve()
  }
  result() {
    return {closed: this.#stop.signal.aborted, connected: this.#wire !== undefined, startedAt: this.#startedAt ?? null, endedAt: this.#endedAt ?? null, input_frames: this.#received,
      output_frames: this.#sent, input_outside_capture: this.#unusedInput, input_released: this.#releasedInput,
      generation: this.#generation, remote_playback: 'unobserved', error: this.#failure ?? null}
  }
}
