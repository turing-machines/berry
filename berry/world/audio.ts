/** Acoustic evidence, never account identity or permission to act. Offsets are
 * half-open sample ranges in the supplied mono 16 kHz PCM, including silence. */
export type AcousticObservation = Readonly<{
  model: string
  samples: number
  speech: readonly Readonly<{ start: number; end: number }>[]
  speakers: readonly Readonly<{ start: number; end: number; vector: readonly number[] }>[]
}>

export interface AcousticFeatures {
  extract(pcm16: Uint8Array, signal?: AbortSignal): Promise<AcousticObservation>
}

/** One complete bounded utterance. No partial text or invented word timing. */
export type Transcript = Readonly<{ model: string; samples: number; text: string }>
export interface SpeechTranscription {
  transcribe(pcm16: Uint8Array, signal?: AbortSignal): Promise<Transcript>
}

export type OwnerVoiceObservation =
  | Readonly<{ label: "owner" | "other"; revision: string; model: string; policy: string; similarity: number }>
  | Readonly<{ label: "unknown"; revision: string; reason?: string; model?: string; policy?: string }>
export interface OwnerVoiceRecognition {
  identify(pcm16: Uint8Array, signal?: AbortSignal): Promise<OwnerVoiceObservation>
}
