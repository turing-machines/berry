import {randomUUID} from 'node:crypto'
import {Device, type DeviceEnvironment, type DeviceObservation} from '../../machine/device.ts'
import {captureFormat, audioCaptureInterface, type AudioCapture, type AudioCaptureResult, type AudioPacket} from '../../machine/audio.ts'
import {address, immutable} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import type {AudioHelper} from './helper.ts'

// A concrete implementation of the bounded native-helper protocol. WASAPI and
// ALSA provide independent native implementations; neither leaks into this owner.
export class NativeAudioDevice extends Device implements AudioCapture {
  readonly interfaces = Object.freeze([audioCaptureInterface])
  readonly sharing: AudioCapture['sharing']
  readonly #helper: AudioHelper
  readonly #endpoint: string
  readonly #maxSamples: number
  readonly #lifetime = new AbortController()
  #pending: Promise<AudioCaptureResult> | undefined

  constructor(component: string, scope: string, endpoint: string, environment: DeviceEnvironment,
    observation: DeviceObservation, helper: AudioHelper, maxSamples: number) {
    super({component, id: 'input-' + address(endpoint).slice(7), identity: address({scope, endpoint}), instance: randomUUID()}, environment, observation)
    this.#helper = helper; this.#endpoint = endpoint; this.#maxSamples = maxSamples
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
    if (!isObject(value) || value.scope !== this.#helper.scope || value.endpoint !== this.#endpoint
      || !['complete', 'partial', 'refused'].includes(String(value.status)) || typeof value.reason !== 'string' || value.reason.length > 1024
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
    const bytes = Buffer.from(value.pcm16, 'base64')
    if (bytes.toString('base64') !== value.pcm16 || bytes.length !== Number(value.samples) * 2) throw new Error('Audio capture bytes do not match their sample observation')
    let count = 0
    for (const packet of value.packets) {
      if (!isObject(packet) || packet.offset !== count || !Number.isSafeInteger(packet.samples) || Number(packet.samples) < 1
        || typeof packet.position !== 'string' || !/^\d{1,20}$/.test(packet.position) || typeof packet.timestamp !== 'string' || !/^\d{1,20}$/.test(packet.timestamp)
        || typeof packet.discontinuity !== 'boolean' || typeof packet.silent !== 'boolean' || typeof packet.timestampValid !== 'boolean') throw new Error('Invalid audio packet provenance; capture outcome is uncertain')
      count += Number(packet.samples)
    }
    if (count !== value.samples || value.status === 'complete' && (count !== maximum || value.stop !== 'confirmed' || value.drain !== 'confirmed')
      || value.status === 'refused' && (count !== 0 || value.stop !== 'not-started' || value.drain !== 'not-started' || value.discardedTailSamples !== 0)
      || value.status !== 'refused' && (value.stop === 'not-started' || value.drain === 'not-started')
      || value.drain === 'confirmed' && value.stop !== 'confirmed') throw new Error('Audio capture completion contradicts its observations; original capture outcome is uncertain')
    return immutable({status: value.status as AudioCaptureResult['status'], reason: value.reason, stop: value.stop as AudioCaptureResult['stop'],
      drain: value.drain as AudioCaptureResult['drain'], discardedTailSamples: Number(value.discardedTailSamples), segment: count ? {
        device: this.reference, name: value.name, use: call.id, format: captureFormat, samples: count, pcm16: value.pcm16,
        packets: value.packets as AudioPacket[], conversion: value.conversion, bufferSamples: Number(value.bufferSamples),
        clocks: value.clocks as {offset: string; position: string; timestamp: string}} : null})
  }
}
