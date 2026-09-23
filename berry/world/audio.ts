import type { AudioSource } from "./media.ts"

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

/** The kind of device a person records on: its microphone and processing shape their voice's embedding. */
export type VoiceDevice = "desktop" | "phone" | "web"
export const VOICE_DEVICES: readonly VoiceDevice[] = ["desktop", "phone", "web"]

/** Whose voice an utterance is, as Cloud judged it against the owner's profile from the utterance's own sound. A
 * decided label carries the calibrated belief behind it. */
export type OwnerVoiceObservation = Readonly<{
  label: "owner" | "other" | "unknown"
  revision: string
  reason?: "not_enrolled" | "not_offered" | "model_changed" | "profile_changed" | "policy_changed" | "too_short"
  model?: string
  policy?: string
  probability?: number
  similarity?: number
  seconds?: number
}>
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
  /** The device the sound is captured on: the owner's profile keeps each device's voice apart. */
  device?: VoiceDevice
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

/** A captured recording's sound, lane by lane, kept beside its transcript on the capture's clock: the same samples
 * its speech streams heard, so a line can be heard again and a recording replayed through another pipeline. Outside
 * the graph, so a recording's sound can be let go while its transcript stands. */
export interface RecordingSounds {
  /** A lane's keeping from the capture clock's zero; the lane's sound before `origin` is silence. */
  keep(recording: string, source: AudioSource, origin: number): SoundKeeping
  /** Whether any of a lane's sound was kept. */
  has(recording: string, source: AudioSource): boolean
  /** The lane's sound over [start, end) on the capture's clock as a mono 16 kHz PCM16 WAV, cut to what was kept, or
   * nothing where none of it was. */
  read(recording: string, source: AudioSource, start: number, end: number): Uint8Array | undefined
}
/** Keeping never fails the recording: a disk that fills or refuses ends the keeping alone. */
export interface SoundKeeping {
  write(pcm16: Uint8Array): void
  close(): void
}
