import type { MediaSession, MediaSessionOptions } from "./media-session.ts"

export type CallOptions = MediaSessionOptions & Readonly<{
  model: string
  voice?: string
}>

/** A call: one media session whose owner is a live model in a session of the machine. */
export interface Call extends MediaSession {
  readonly sessid: string
}

export interface CallHost {
  /** The host generation, including negotiations which have no Berry session yet. */
  readonly lifetime?: AbortSignal
  readonly liveModelNames: readonly string[]
  /** The context name every call session is launched under, so a projection can tell a call from other work. */
  readonly callName?: string
  startCall(options: CallOptions): Call | Promise<Call>
}
