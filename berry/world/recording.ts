import type { MediaSession, MediaSessionOptions } from "./media-session.ts"

export type RecordingOptions = MediaSessionOptions

/** A recording: one media session whose owner is a passive recording the machine transcribes what it hears into. */
export interface Recording extends MediaSession {
  readonly id: string
}

export interface RecordingHost {
  /** The host generation, including negotiations which have no recording yet. */
  readonly lifetime?: AbortSignal
  startRecording(options: RecordingOptions): Recording | Promise<Recording>
}
