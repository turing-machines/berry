import type { MediaSession, MediaSessionOptions } from "./media-session.ts"

export type VoiceCallOptions = MediaSessionOptions & Readonly<{
  model: string
  voice?: string
  /** The languages the person speaks, the client's own first: a hint for the live model's hearing. */
  languages?: readonly string[]
}>

/** A voice call: one media session whose owner is a live model in a session of the machine. */
export interface VoiceCall extends MediaSession {
  readonly sessid: string
}

export interface VoiceCallHost {
  /** The host generation, including negotiations which have no Berry session yet. */
  readonly lifetime?: AbortSignal
  readonly liveModelNames: readonly string[]
  /** The context name every call session is launched under, so a projection can tell a call from other work. */
  readonly callName?: string
  startCall(options: VoiceCallOptions): VoiceCall | Promise<VoiceCall>
}
