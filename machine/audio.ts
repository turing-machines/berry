import {Device, deviceReferenceSchema, type DeviceReference, type DeviceDiscovery} from './device.ts'
import type {Tool} from './control/tool.ts'
import {validateInput, type ToolDefinition} from './control/tool-definition.ts'
import {immutable} from './memory/value.ts'

export const captureFormat = Object.freeze({encoding: 'pcm_s16le', sampleRate: 16000, channels: 1} as const)
export const audioCaptureInterface = Object.freeze({name: 'berry.audio-capture', version: 2})
export type AudioCaptureRequest = Readonly<{device: DeviceReference; samples: number}>
// Clock observations are backend-qualified, never History positions. A false
// discontinuity flag means no gap was reported, not that none occurred upstream.
export type AudioPacket = Readonly<{offset: number; samples: number; position: string; timestamp: string;
  discontinuity: boolean; silent: boolean; timestampValid: boolean}>
export type AudioSegment = Readonly<{device: DeviceReference; name: string; use: string; format: typeof captureFormat;
  samples: number; pcm16: string; packets: readonly AudioPacket[]; conversion: string;
  clocks: Readonly<{offset: string; position: string; timestamp: string}>; bufferSamples: number}>
export type AudioCaptureResult = Readonly<{status: 'complete' | 'partial' | 'refused'; reason: string;
  stop: 'confirmed' | 'unknown' | 'not-started'; drain: 'confirmed' | 'unknown' | 'not-started'; discardedTailSamples: number; segment: AudioSegment | null}>
export interface AudioCapture {
  readonly sharing: Readonly<{device: 'single-call' | 'concurrent'; environment: 'shared' | 'exclusive' | 'unspecified'}>
  capture(samples: number, call: Readonly<{id: string; signal: AbortSignal}>): Promise<AudioCaptureResult>
}

// This projection selects a dynamic device behind one admitted family contract.
// The selected Device remains the only operation/use owner.
export class AudioCaptureTool implements Tool {
  readonly definition: ToolDefinition
  readonly #provider: DeviceDiscovery
  constructor(provider: DeviceDiscovery) {
    this.#provider = provider
    this.definition = immutable({name: provider.id + '.capture',
      description: 'Capture one finite segment from an exact device.reference previously returned by this component\'s devices operation. samples bounds mono PCM16 at 16000 Hz, up to 240000 (15 seconds); the installed configuration may impose a lower limit. A busy, denied, stale or unavailable device refuses before recording. Complete means the sample bound and confirmed stop/drain, not gap-free audio. Partial results retain original bytes and packet clocks. A lost result is uncertain; recording again cannot recover it. ASR requires its own granted operation.',
      input: {type: 'object', properties: {device: deviceReferenceSchema, samples: {type: 'integer', minimum: 1, maximum: 240000}},
        required: ['device', 'samples'], additionalProperties: false}, output: {type: 'object'}})
  }
  async execute(args: unknown, call: Parameters<Tool['execute']>[1]) {
    validateInput(this.definition, args); call.signal.throwIfAborted()
    const request = args as AudioCaptureRequest
    const device = this.#provider.devices.find(device => device instanceof Device && device.component === this.#provider.id && device.matches(request.device))
    if (!device || !device.interfaces.some(contract => contract.name === audioCaptureInterface.name && contract.version === audioCaptureInterface.version)
      || typeof (device as unknown as AudioCapture).capture !== 'function') return {isError: true, content: {
        status: 'refused', reason: 'Device reference is unavailable, stale, foreign or lacks the admitted audio interface; discover this component before a new capture',
        stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, segment: null}}
    const result = await (device as Device & AudioCapture).capture(request.samples, call)
    return {isError: result.status !== 'complete', content: result}
  }
}
