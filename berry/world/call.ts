import type { LiveEvent, LiveSession } from "../model.ts"

export type CallOptions = Readonly<{
  model: string
  voice?: string
  maxDurationMs?: number
  onEvent: (event: LiveEvent) => void
}>

export interface Call {
  readonly sessid: string
  readonly ready: Promise<LiveSession["rate"]>
  input(pcm16: Uint8Array): void
  close(): Promise<boolean>
}

export interface CallHost {
  /** The host generation, including negotiations which have no Berry session yet. */
  readonly lifetime?: AbortSignal
  readonly liveModelNames: readonly string[]
  /** The context name every call session is launched under, so a projection can tell a call from other work. */
  readonly callName?: string
  startCall(options: CallOptions): Call | Promise<Call>
}
