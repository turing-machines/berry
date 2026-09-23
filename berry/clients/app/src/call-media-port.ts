export type CallIceServer = { urls: string; username?: string; credential?: string }
/** How sound is taken: a call cancels the echo of what Berry says through the speakers and suppresses noise for the
 * model; a recording keeps the room as it sounds and, where the platform gives it (the desktop shell on Windows), also
 * takes what the computer itself plays, digitally: a microphone hearing a video or a call through the speakers was
 * gated by the laptop's own driver into fragments (desktop 2026-09-23: 10–70% of frames arrived as exact zeros).
 * A recording adapts nothing either: an automatic gain and a noise suppressor still settling after a loud video
 * bent the owner's next short phrase away from their voice profile, which is captured unprocessed (phone 2026-09-23). */
export type CaptureProfile = Readonly<{ echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean; system: boolean }>
export const CALL_CAPTURE: CaptureProfile = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, system: false }
export const RECORDING_CAPTURE: CaptureProfile = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, system: true }
/** The microphone's own constraints: what the platform's capture takes of a profile. */
export const microphoneConstraints = ({ system: _system, ...constraints }: CaptureProfile): Omit<CaptureProfile, "system"> => constraints
/** The same constraints in the words native WebRTC reads. react-native-webrtc hands audio constraints to the engine by
 * name, and the engine knows only the goog* switches: the standard names were ignored, and every Android recording ran
 * through the platform's echo canceller and noise suppressor (phone 2026-09-23: "AcousticEchoCanceler: ... is now:
 * enabled" under echoCancellation false). */
export const nativeMicrophoneConstraints = (profile: CaptureProfile): Readonly<{ googEchoCancellation: boolean; googNoiseSuppression: boolean; googAutoGainControl: boolean }> =>
  ({ googEchoCancellation: profile.echoCancellation, googNoiseSuppression: profile.noiseSuppression, googAutoGainControl: profile.autoGainControl })
export type CallSignal = { type: "offer" | "answer"; sdp: string } | { type: "candidate"; candidate: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null } }
export interface CallMedia {
  offer(): Promise<void>
  signal(value: CallSignal): Promise<void>
  mute(muted: boolean): void
  close(): void
  /** What the platform's jitter buffer did with the road so far, as numbers; nothing where the platform is silent. */
  stats?(): Promise<Readonly<Record<string, number>>>
  /** The microphone already has what the computer plays cancelled from it (echoCancellation "all"). */
  readonly echoCancelled?: boolean
}
