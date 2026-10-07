import {Device, deviceReferenceSchema, type DeviceReference, type DeviceDiscovery} from './device.ts'
import type {Tool} from './control/tool.ts'
import {validateInput, type ToolDefinition} from './control/tool-definition.ts'
import {immutable} from './memory/value.ts'
import type {Port} from './ports/port.ts'

export const captureFormat = Object.freeze({encoding: 'pcm_s16le', sampleRate: 16000, channels: 1} as const)
export const audioCaptureInterface = Object.freeze({name: 'berry.audio-capture', version: 2})
export const audioRecordingInterface = Object.freeze({name: 'berry.audio-recording', version: 1})
export type AudioRecordingResult = Readonly<{status: 'complete' | 'partial' | 'refused'; reason: string;
  stop: AudioCaptureResult['stop']; drain: AudioCaptureResult['drain']; discardedTailSamples: number;
  segments: number; samples: number}>
// One admitted use, with ordered segments retained through its existing Port.
// Offsets count delivered PCM, not unobserved source frames or wall-clock time.
export type AudioRecordingSegment = Readonly<{sequence: number; offset: number; segment: AudioSegment}>
export interface AudioRecording {
  record(seconds: number, call: Readonly<{id: string; signal: AbortSignal; port: Port}>): Promise<AudioRecordingResult>
}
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

export class AudioRecordingTool implements Tool {
  readonly definition: ToolDefinition
  readonly #provider: DeviceDiscovery
  constructor(provider: DeviceDiscovery, maximumSeconds: number) {
    this.#provider = provider
    this.definition = immutable({name: provider.id + '.record',
      description: 'Record continuously from the exact discovered device.reference, opening it once. seconds sets the requested PCM duration at 16000 Hz, not wall-time or gap-free coverage. Ordered output Port messages contain {sequence,offset,segment}. This use belongs to the active call and cannot survive host loss. Send {stop:true} to this call input Port to stop early, or cancel the execution. A full buffer, failed retention or changed device ends the original recording; no automatic reopen, dropped-frame concealment or retry. Inspect the final stop/drain result and original packet flags. Each output segment is separately retained; uncommitted tail after failure remains uncertain. Finite ASR is a separate granted operation.',
      input: {type: 'object', properties: {device: deviceReferenceSchema, seconds: {type: 'integer', minimum: 1, maximum: maximumSeconds, description: 'Requested retained PCM duration. Native acquisition also has a wall-time allowance of this duration plus three seconds, with separately bounded process cleanup.'}},
        required: ['device', 'seconds'], additionalProperties: false}, output: {type: 'object'}})
  }
  async execute(args: unknown, call: Parameters<Tool['execute']>[1]) {
    validateInput(this.definition, args); call.signal.throwIfAborted()
    const request = args as {device: DeviceReference; seconds: number}
    const device = this.#provider.devices.find(device => device.component === this.#provider.id && device.matches(request.device))
    if (!call.port || !device || !device.interfaces.some(contract => contract.name === audioRecordingInterface.name && contract.version === audioRecordingInterface.version)
      || typeof (device as unknown as AudioRecording).record !== 'function') return {isError: true, content: {
        status: 'refused', reason: 'Recording requires its admitted Port and an exact available device with the recording interface; discover before new work',
        stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, segments: 0, samples: 0}}
    const result = await (device as Device & AudioRecording).record(request.seconds, {...call, port: call.port})
    return {isError: result.status !== 'complete', content: result}
  }
}
