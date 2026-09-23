import type { MediaSession, MediaSessionOptions } from "./media-session.ts"
import type { VoiceDevice } from "./audio.ts"

export type RecordingOptions = MediaSessionOptions & Readonly<{
  /** The client's microphone already has what the computer plays cancelled from it: loudness is no echo evidence. */
  echoCancelled?: boolean
  /** The device the client records on: the owner's profile keeps each device's voice apart. */
  device?: VoiceDevice
}>

/** A recording: one media session whose owner is a passive recording the machine transcribes what it hears into. */
export interface Recording extends MediaSession {
  readonly id: string
}

export interface RecordingHost {
  /** The host generation, including negotiations which have no recording yet. */
  readonly lifetime?: AbortSignal
  startRecording(options: RecordingOptions): Recording | Promise<Recording>
}
