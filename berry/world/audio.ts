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

/** One settled utterance of a stream, on the stream's own 16 kHz sample clock
 * counted from its opening. No partial hypotheses: text is final when it arrives. */
export type SpeechUtterance = Readonly<{ sequence: number; start: number; end: number; text: string; model: string; owner?: OwnerVoiceObservation }>
export type SpeechEvent =
  | Readonly<{ kind: "utterance"; utterance: SpeechUtterance }>
  /** Speech the stream heard but could not carry: the span stands as a gap, never as silence. */
  | Readonly<{ kind: "dropped"; sequence: number; start: number; end: number; reason: string }>
  | Readonly<{ kind: "end"; error?: Error }>
export type SpeechStreamOptions = Readonly<{
  onEvent: (event: SpeechEvent) => void
  signal?: AbortSignal
  /** Ask for an owner decision beside each utterance; without a profile it is unknown. */
  owner?: boolean
  maxDurationMs?: number
}>
/** Every stream speaks and hears mono PCM16 at this rate; spans and offsets count its samples. */
export const SPEECH_RATE = 16_000
/** Continuous mono 16 kHz PCM16 in; utterances out in sequence order. close() flushes
 * what was heard and the end event follows the last utterance. */
export interface SpeechStream {
  input(pcm16: Uint8Array): void
  close(): void
}
export interface SpeechStreams {
  open(options: SpeechStreamOptions): Promise<SpeechStream>
}
