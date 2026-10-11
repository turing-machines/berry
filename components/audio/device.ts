import {randomUUID} from 'node:crypto'
import {Device, type DeviceEnvironment, type DeviceObservation} from '../../machine/device.ts'
import {captureFormat, audioCaptureInterface, audioRecordingInterface, type AudioCapture, type AudioCaptureResult, type AudioPacket, type AudioRecording, type AudioRecordingResult} from '../../machine/audio.ts'
import {address, immutable} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {validateBase64} from '../../utils/base64.ts'
import type {AudioHelper} from './helper.ts'

// A concrete implementation of the bounded native-helper protocol. WASAPI and
// ALSA provide independent native implementations; neither leaks into this owner.
export class NativeAudioDevice extends Device implements AudioCapture, AudioRecording {
  readonly interfaces
  readonly sharing: AudioCapture['sharing']
  readonly #helper: AudioHelper
  readonly #endpoint: string
  readonly #maxSamples: number
  readonly #lifetime = new AbortController()
  readonly #recording: Readonly<{maxSeconds: number; segmentSamples: number}> | undefined
  #pending: Promise<unknown> | undefined

  constructor(component: string, scope: string, endpoint: string, environment: DeviceEnvironment,
    observation: DeviceObservation, helper: AudioHelper, maxSamples: number, recording?: Readonly<{maxSeconds: number; segmentSamples: number}>) {
    super({component, id: 'input-' + address(endpoint).slice(7), identity: address({scope, endpoint}), instance: randomUUID()}, environment, observation)
    this.#helper = helper; this.#endpoint = endpoint; this.#maxSamples = maxSamples
    this.#recording = recording ? immutable(recording) : undefined
    this.interfaces = Object.freeze([audioCaptureInterface, ...(recording ? [audioRecordingInterface] : [])])
    this.sharing = Object.freeze({device: 'single-call', environment: helper.sharing})
  }
  async capture(samples: number, call: Readonly<{id: string; signal: AbortSignal}>): Promise<AudioCaptureResult> {
    call.signal.throwIfAborted()
    const refuse = (reason: string): AudioCaptureResult => ({status: 'refused', reason, stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, segment: null})
    try {this.requireAvailable(); this.#helper.verify()} catch (error) {return refuse(error instanceof Error ? error.message : 'Device access is unavailable')}
    if (!Number.isSafeInteger(samples) || samples < 1 || samples > this.#maxSamples) return refuse('Capture exceeds the configured finite sample allowance')
    if (this.#pending) return refuse('This device already owns a capture; start a new call after it finishes')
    const pending = this.#capture(samples, {id: call.id, signal: AbortSignal.any([call.signal, this.#lifetime.signal])})
    this.#pending = pending
    try {return await pending} finally {if (this.#pending === pending) this.#pending = undefined}
  }
  async close(detail = 'The supplying component was closed'): Promise<void> {
    this.withdraw(Date.now(), detail); this.#lifetime.abort()
    if (this.#pending) await Promise.allSettled([this.#pending])
  }
  async #capture(maximum: number, call: Readonly<{id: string; signal: AbortSignal}>): Promise<AudioCaptureResult> {
    const value = await this.#helper.invoke({operation: 'capture', scope: this.#helper.scope, endpoint: this.#endpoint, samples: maximum}, call.signal, 20000)
    return this.#result(value, maximum, call.id)
  }
  async record(seconds: number, call: Parameters<AudioRecording['record']>[1]): Promise<AudioRecordingResult> {
    call.signal.throwIfAborted()
    const refuse = (reason: string): AudioRecordingResult => ({status: 'refused', reason, stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, segments: 0, samples: 0})
    try {this.requireAvailable(); this.#helper.verify()} catch (error) {return refuse(error instanceof Error ? error.message : 'Device is unavailable')}
    if (!this.#recording || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > this.#recording.maxSeconds) return refuse('Recording exceeds the configured duration or is unsupported')
    if (this.#pending) return refuse('This device already owns an active use')
    const stop = new AbortController()
    let active = true, invalidControl = false
    // Input and cancellation do not wait behind output admission. Control closes
    // the pending receiver when this call ends; no separate session registry.
    void call.port.receive().then(message => {
      if (!active) return
      invalidControl = !isObject(message.content) || message.content.stop !== true || Object.keys(message.content).length !== 1
      stop.abort()
    }, () => {if (active) stop.abort()})
    const pending = this.#record(seconds, call, AbortSignal.any([call.signal, this.#lifetime.signal, stop.signal]))
    this.#pending = pending
    try {
      const result = await pending
      return invalidControl ? {...result, status: result.status === 'refused' ? 'refused' : 'partial', reason: 'Invalid recording control input; expected exactly {stop:true}. No continuation was requested.'} : result
    } finally {active = false; if (this.#pending === pending) this.#pending = undefined}
  }
  async #record(seconds: number, call: Parameters<AudioRecording['record']>[1], signal: AbortSignal): Promise<AudioRecordingResult> {
    const maximum = seconds * 16000, segmentSamples = this.#recording!.segmentSamples
    let offset = 0, sequence = 0, metadata: string | undefined, result: AudioRecordingResult | undefined
    const publish = async (segment: NonNullable<AudioCaptureResult['segment']>) => {
      await call.port.emit({id: 'segment-' + sequence, kind: 'message', content: {sequence, offset, segment}})
      offset += segment.samples; sequence++
    }
    await this.#helper.stream({operation: 'record', scope: this.#helper.scope, endpoint: this.#endpoint, samples: maximum, segmentSamples},
      signal, seconds * 1000 + 5000, async message => {
        if (!isObject(message) || result || !['segment', 'end'].includes(String(message.kind)) || message.offset !== offset || message.sequence !== sequence)
          throw new Error('Recording sequence is invalid; original interval is uncertain')
        const value = this.#result(message.value, segmentSamples + 16000, call.id, maximum - offset)
        if (value.status === 'refused' && offset > 0) throw new Error('A started recording cannot become a pre-dispatch refusal')
        if (isObject(message.value) && message.kind === 'segment' && message.value.invalidated) throw new Error('An invalidated recording cannot publish a live segment')
        if (value.segment) {
          const observed = address({name: value.segment.name, format: value.segment.format, clocks: value.segment.clocks,
            conversion: value.segment.conversion, bufferSamples: value.segment.bufferSamples})
          if (metadata !== undefined && metadata !== observed) throw new Error('Recording format or clock profile changed; no new epoch was admitted')
          metadata = observed
        }
        if (offset + (value.segment?.samples ?? 0) > maximum) throw new Error('Recording exceeded its admitted sample bound')
        if (message.kind === 'segment' && (!value.segment || value.segment.samples < segmentSamples || value.status !== 'partial'
          || value.stop !== 'unknown' || value.drain !== 'unknown')) throw new Error('Invalid live recording segment')
        if (value.segment) await publish(value.segment)
        if (message.kind === 'end') result = {status: value.status, reason: value.reason, stop: value.stop, drain: value.drain,
          discardedTailSamples: value.discardedTailSamples, segments: sequence, samples: offset}
      })
    if (!result) throw new Error('Recording ended without a terminal observation; previously admitted segments remain retained')
    return result
  }
  #result(value: unknown, maximum: number, callId: string, completeSamples = maximum): AudioCaptureResult {
    if (!isObject(value) || value.scope !== this.#helper.scope || value.endpoint !== this.#endpoint
      || !['complete', 'partial', 'refused'].includes(String(value.status)) || typeof value.reason !== 'string' || value.reason.length > 1024
      || typeof value.invalidated !== 'boolean'
      || typeof value.name !== 'string' || !value.name || value.name.length > 512
      || !['confirmed', 'unknown', 'not-started'].includes(String(value.stop)) || !['confirmed', 'unknown', 'not-started'].includes(String(value.drain))
      || !Number.isSafeInteger(value.discardedTailSamples) || Number(value.discardedTailSamples) < 0
      || typeof value.pcm16 !== 'string' || value.pcm16.length > maximum * 8 / 3 + 4 || !Number.isSafeInteger(value.samples)
      || Number(value.samples) < 0 || Number(value.samples) > maximum || !Array.isArray(value.packets) || value.packets.length > 4096
      || typeof value.conversion !== 'string' || value.conversion.length > 256 || !Number.isInteger(value.bufferSamples)
      || Number(value.bufferSamples) < 0 || Number(value.bufferSamples) > 16000 || !isObject(value.clocks)
      || Object.entries(value.clocks).length !== 3 || Object.values(value.clocks).some(clock => typeof clock !== 'string' || clock.length > 512)
      || !['offset', 'position', 'timestamp'].every(key => Object.hasOwn(value.clocks!, key)))
      throw new Error('Invalid audio capture reply; original capture outcome is uncertain')
    validateBase64(value.pcm16, 'capture.pcm16')
    if (Buffer.byteLength(value.pcm16, 'base64') !== Number(value.samples) * 2) throw new Error('Audio capture bytes do not match their sample observation')
    let count = 0
    for (const packet of value.packets) {
      if (!isObject(packet) || packet.offset !== count || !Number.isSafeInteger(packet.samples) || Number(packet.samples) < 1
        || typeof packet.position !== 'string' || !/^\d{1,20}$/.test(packet.position) || typeof packet.timestamp !== 'string' || !/^\d{1,20}$/.test(packet.timestamp)
        || typeof packet.discontinuity !== 'boolean' || typeof packet.silent !== 'boolean' || typeof packet.timestampValid !== 'boolean') throw new Error('Invalid audio packet provenance; capture outcome is uncertain')
      count += Number(packet.samples)
    }
    if (count !== value.samples || value.status === 'complete' && (count !== completeSamples || value.stop !== 'confirmed' || value.drain !== 'confirmed')
      || value.status === 'refused' && (count !== 0 || value.stop !== 'not-started' || value.drain !== 'not-started' || value.discardedTailSamples !== 0)
      || value.status !== 'refused' && (value.stop === 'not-started' || value.drain === 'not-started')
      || value.drain === 'confirmed' && value.stop !== 'confirmed') throw new Error('Audio capture completion contradicts its observations; original capture outcome is uncertain')
    if (value.invalidated) this.withdraw(Date.now(), 'Native endpoint access was invalidated; explicit discovery must supply a new instance. ' + value.reason)
    return immutable({status: value.status as AudioCaptureResult['status'], reason: value.reason, stop: value.stop as AudioCaptureResult['stop'],
      drain: value.drain as AudioCaptureResult['drain'], discardedTailSamples: Number(value.discardedTailSamples), segment: count ? {
        device: this.reference, name: value.name, use: callId, format: captureFormat, samples: count, pcm16: value.pcm16,
        packets: value.packets as AudioPacket[], conversion: value.conversion, bufferSamples: Number(value.bufferSamples),
        clocks: value.clocks as {offset: string; position: string; timestamp: string}} : null})
  }
}
