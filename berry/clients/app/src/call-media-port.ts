export type CallIceServer = { urls: string; username?: string; credential?: string }
export type CallSignal = { type: "offer" | "answer"; sdp: string } | { type: "candidate"; candidate: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null } }
export interface CallMedia {
  offer(): Promise<void>
  signal(value: CallSignal): Promise<void>
  mute(muted: boolean): void
  close(): void
  /** What the platform's jitter buffer did with the road so far, as numbers; nothing where the platform is silent. */
  stats?(): Promise<Readonly<Record<string, number>>>
}
