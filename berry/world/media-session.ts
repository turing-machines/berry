import type { LiveEvent } from "../model.ts"
import type { AudioRates } from "./media.ts"

/** What an owner of a media road promises its signaling socket: readiness with the rates the road is configured
 * by, the sound going in until the close, and one close. A call names its session, a recording its recording. */
export interface MediaSession {
  readonly ready: Promise<AudioRates>
  input(pcm16: Uint8Array): void
  close(): Promise<boolean>
}

/** What every owner is opened with: how long at most, and where its events go. */
export type MediaSessionOptions = Readonly<{
  /** Attach media to an already invoked routine; omitted when the button starts it. */
  sessid?: string
  maxDurationMs?: number
  onEvent: (event: LiveEvent) => void
}>
