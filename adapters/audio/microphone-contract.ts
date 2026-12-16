import type {DeviceDiscovery, DeviceReference} from './device.ts'
import type {InvocationContext} from '../../runtime/control/executor.ts'

export const captureFormat = Object.freeze({encoding: 'pcm_s16le', sampleRate: 16000, channels: 1} as const)
export type AudioRecordingResult = Readonly<{status: 'complete' | 'partial' | 'refused'; reason: string;
  stop: AudioCaptureResult['stop']; drain: AudioCaptureResult['drain']; discardedTailSamples: number;
  segments: number; samples: number}>
// One admitted use, with ordered segments retained through its existing Port.
// Offsets count delivered PCM, not unobserved source frames or wall-clock time.
export type AudioRecordingSegment = Readonly<{sequence: number; offset: number; segment: AudioSegment}>
export interface AudioRecording {
  record(seconds: number, ctx: Pick<InvocationContext, 'id' | 'signal' | 'io'>): Promise<AudioRecordingResult>
}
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
  capture(samples: number, ctx: Pick<InvocationContext, 'id' | 'signal'>): Promise<AudioCaptureResult>
}

// A supplier lends only the selected microphone operations. Recording and finite
// capture are independent, including for implementations offering just one.
export type MicrophoneOperations = Readonly<(AudioCapture & Partial<AudioRecording>) | (AudioRecording & Partial<AudioCapture>)>

export interface MicrophoneSource extends DeviceDiscovery {
  microphone(reference: DeviceReference): MicrophoneOperations | undefined
}
