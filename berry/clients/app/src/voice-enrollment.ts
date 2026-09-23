import { AccountClient, AccountError, type VoiceProfileStatus } from "./account-client.ts"
import { SPEECH_RATE } from "./pcm.ts"
import type { VoiceCapture } from "./voice-capture-port.ts"
import type { VoiceDevice } from "./voice-device.ts"

export type VoiceEnrollmentPhase = "loading" | "idle" | "listening" | "captured" | "saving" | "removing"
export type VoiceEnrollmentState = Readonly<{
  phase: VoiceEnrollmentPhase
  /** The profile as the account last read it: its revision is what every change names. */
  profile?: VoiceProfileStatus
  /** While listening: how long and how loud; once captured: how long. */
  elapsedMs?: number
  level?: number
  error?: string
  notice?: string
}>

/** One person teaching Berry their voice: read the profile, listen for a bounded while, save what was heard under
 * the revision that was read, or remove the profile under it. Cloud alone judges the sound; a refusal comes back
 * as words. The state is one snapshot the screen renders. */
export class VoiceEnrollment {
  /** How long the microphone stays open at most, and how long the person speaks at least: 10 to 15 seconds is what
   * people will give, and the profile grows from their confirmed speech in recordings after that. */
  static readonly LISTEN_SECONDS = 15
  static readonly MINIMUM_SECONDS = 10
  readonly #client: AccountClient
  readonly #capture: VoiceCapture
  readonly #changed: (state: VoiceEnrollmentState) => void
  readonly #device: VoiceDevice
  #state: VoiceEnrollmentState = { phase: "loading" }
  #sample: Uint8Array | undefined
  #listening: AbortController | undefined
  #ended = false

  constructor(client: AccountClient, capture: VoiceCapture, changed: (state: VoiceEnrollmentState) => void, device: VoiceDevice) {
    this.#client = client
    this.#device = device
    this.#capture = capture
    this.#changed = changed
  }

  get state(): VoiceEnrollmentState { return this.#state }
  /** What was heard, in seconds, once captured. */
  get capturedSeconds(): number { return this.#sample === undefined ? 0 : this.#sample.length / 2 / SPEECH_RATE }

  async refresh(): Promise<void> {
    try {
      const profile = await this.#client.voiceProfile()
      this.#change({ phase: "idle", profile })
    } catch (error) { this.#change({ phase: "idle", error: this.#words(error) }) }
  }

  /** The microphone opens; the person speaks; it closes at the bound or at their stop. */
  async listen(): Promise<void> {
    if (this.#state.phase !== "idle" && this.#state.phase !== "captured") return
    const controller = new AbortController()
    this.#listening = controller
    this.#sample = undefined
    this.#change({ phase: "listening", profile: this.#state.profile, elapsedMs: 0, level: 0 })
    try {
      const sample = await this.#capture({ seconds: VoiceEnrollment.LISTEN_SECONDS, signal: controller.signal,
        onLevel: (level, elapsedMs) => { if (this.#listening === controller) this.#change({ ...this.#state, level, elapsedMs }) } })
      if (this.#ended) return
      this.#sample = sample
      const elapsedMs = Math.round(this.capturedSeconds * 1000)
      if (this.capturedSeconds < VoiceEnrollment.MINIMUM_SECONDS) {
        this.#sample = undefined
        this.#change({ phase: "idle", profile: this.#state.profile, error: `Keep talking for at least ${VoiceEnrollment.MINIMUM_SECONDS} seconds so Berry can learn your voice.` })
        return
      }
      this.#change({ phase: "captured", profile: this.#state.profile, elapsedMs })
    } catch (error) {
      this.#change({ phase: "idle", profile: this.#state.profile, error: this.#words(error) })
    } finally { if (this.#listening === controller) this.#listening = undefined }
  }

  stop(): void { this.#listening?.abort() }

  discard(): void {
    if (this.#state.phase !== "captured") return
    this.#sample = undefined
    this.#change({ phase: "idle", profile: this.#state.profile })
  }

  async save(): Promise<void> {
    const sample = this.#sample, revision = this.#state.profile?.revision
    if (this.#state.phase !== "captured" || sample === undefined || revision === undefined) return
    this.#change({ phase: "saving", profile: this.#state.profile })
    try {
      const profile = await this.#client.enrollVoice(sample, revision, this.#device)
      this.#sample = undefined
      this.#change({ phase: "idle", profile, notice: "Your voice is saved. Recordings can now tell your words from others'." })
    } catch (error) {
      if (error instanceof AccountError && error.status === 409) { await this.refresh(); this.#change({ ...this.#state, error: "Your voice profile changed elsewhere. Record it again." }); this.#sample = undefined; return }
      this.#change({ phase: "captured", profile: this.#state.profile, elapsedMs: Math.round(this.capturedSeconds * 1000), error: this.#words(error) })
    }
  }

  async remove(): Promise<void> {
    const revision = this.#state.profile?.revision
    if (this.#state.phase !== "idle" || revision === undefined || !this.#state.profile?.enrolled) return
    this.#change({ phase: "removing", profile: this.#state.profile })
    try {
      const profile = await this.#client.removeVoice(revision)
      this.#change({ phase: "idle", profile, notice: "Your voice profile was removed." })
    } catch (error) {
      if (error instanceof AccountError && error.status === 409) { await this.refresh(); this.#change({ ...this.#state, error: "Your voice profile changed elsewhere. Look again before removing it." }); return }
      this.#change({ phase: "idle", profile: this.#state.profile, error: this.#words(error) })
    }
  }

  end(): void { this.#ended = true; this.#listening?.abort() }

  /** The next snapshot: the phase and what it carries, with the profile as last read unless the change names one. */
  #change(state: Omit<VoiceEnrollmentState, "profile"> & Readonly<{ profile?: VoiceProfileStatus | undefined }>): void {
    if (this.#ended) return
    const { profile, ...rest } = state
    const held = profile ?? this.#state.profile
    this.#state = { ...rest, ...(held === undefined ? {} : { profile: held }) }
    this.#changed(this.#state)
  }

  #words(error: unknown): string {
    if (error instanceof Error && ["NotAllowedError", "PermissionDeniedError"].includes(error.name)) return "Allow microphone access in system settings to record your voice."
    if (error instanceof Error && error.name === "NotFoundError") return "No microphone was found. Connect one and try again."
    return error instanceof Error ? error.message : "Your voice could not be recorded. Please try again."
  }
}
