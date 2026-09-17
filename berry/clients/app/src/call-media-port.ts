export type CallIceServer = { urls: string; username?: string; credential?: string }
/** How the microphone is taken: a call cancels the echo of what Berry says through the speakers and suppresses
 * noise for the model; a recording keeps the room as it sounds, what the computer plays included. */
export type CaptureProfile = Readonly<{ echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean }>
export const CALL_CAPTURE: CaptureProfile = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
export const RECORDING_CAPTURE: CaptureProfile = { echoCancellation: false, noiseSuppression: false, autoGainControl: true }
export type CallSignal = { type: "offer" | "answer"; sdp: string } | { type: "candidate"; candidate: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null } }
export interface CallMedia {
  offer(): Promise<void>
  signal(value: CallSignal): Promise<void>
  mute(muted: boolean): void
  close(): void
  /** What the platform's jitter buffer did with the road so far, as numbers; nothing where the platform is silent. */
  stats?(): Promise<Readonly<Record<string, number>>>
}
