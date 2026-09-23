import { RECORDING_CAPTURE } from "./call-media-port.ts"
import { voiceDevice } from "./voice-device.ts"
import { MediaSessionClient, type MediaDependencies, type MediaSessionState } from "./media-session-client.ts"

export type RecordingState = MediaSessionState & Readonly<{ recording?: string }>

/** A recording: the same road, and at the other end the machine transcribing what it hears into a recording. */
export class RecordingClient extends MediaSessionClient<RecordingState> {
  readonly kind = "recording" as const
  readonly title = "Recording"
  readonly connectingWords = "Starting…"
  readonly stopLabel = "Stop recording"
  readonly captureProfile = RECORDING_CAPTURE
  protected readonly setupFailure = "Could not start the recording. Please try again."
  protected readonly microphoneWords = "Allow microphone access in system settings to record."
  #recording: string | undefined
  readonly #sessid: string | undefined

  constructor(url: string, dependencies: MediaDependencies, changed: (state: RecordingState) => void, sessid?: string) {
    super(dependencies, changed)
    this.#sessid = sessid
    this.begin(url)
  }

  /** The recording the machine opened, once it is ready: what the chip in the feed names. */
  get recording(): string | undefined { return this.#recording }

  protected snapshot(state: MediaSessionState): RecordingState { return { ...state, ...(this.#recording === undefined ? {} : { recording: this.#recording }) } }

  protected async start(offer: Record<string, any>): Promise<void> {
    const media = await this.capture(offer.iceServers ?? [])
    // The machine judges echo only where the microphone does not already cancel the computer's sound.
    this.send({ type: "start", device: voiceDevice(), ...(this.#sessid === undefined ? {} : { sessid: this.#sessid }), ...(media.echoCancelled === true ? { echo: "cancelled" } : {}) })
    await media.offer()
  }

  protected ready(message: Record<string, any>): void {
    if (typeof message.recording === "string") this.#recording = message.recording
  }

  protected words(code: string): string {
    if (code === "connection_ended") return "The recording connection ended. What was heard is saved."
    if (code === "connection_unavailable") return "Recording is unavailable on this connection. Please try again."
    if (["speech_allowance_ended", "budget_exhausted", "budget_reconciliation_required", "grant_expired"].includes(code)) return "The recording needs more AI allowance. Check Plan & usage before recording again."
    if (code === "speech_not_offered") return "Recording is not available for this agent yet."
    if (code === "speech_access_refused") return "Your account access to recording ended. Sign in again if needed."
    if (code === "speech_unreachable" || code === "speech_unavailable") return "Berry can't reach its transcription service right now. What was heard is saved; record again to continue."
    if (code === "plan_expired" || code === "plan_required" || code === "account_closed") return "Your plan has ended. Check Plan & usage before recording again."
    if (code === "speech_duration_expired") return "The recording reached its time limit. What was heard is saved."
    if (code === "speech_access_ended") return "Your account access to this recording ended. Sign in again if needed."
    if (code === "recording_host_closed") return "Your agent ended this recording."
    if (code === "recording_start_failed") return "The recording could not start. Check your connection and AI allowance, then try again."
    return "The recording connection was interrupted. What was heard is saved."
  }
}
