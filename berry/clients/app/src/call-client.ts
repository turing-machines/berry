import { CALL_CAPTURE } from "./call-media-port.ts"
import { callCaptions } from "./call-captions.ts"
import { MediaSessionClient, type MediaDependencies, type MediaSessionState } from "./media-session-client.ts"

export type CallState = MediaSessionState & Readonly<{ model?: string }>

/** A call: the machine offers its live models, the first is placed, and a live model speaks at the other end. */
export class CallClient extends MediaSessionClient<CallState> {
  readonly kind = "call" as const
  readonly title = "Voice call"
  readonly connectingWords = "Calling…"
  readonly stopLabel = "End call"
  readonly captureProfile = CALL_CAPTURE
  protected readonly setupFailure = "Could not connect the call. Please try again."
  protected readonly microphoneWords = "Allow microphone access in system settings to call Berry."
  #model: string | undefined
  readonly #sessid: string | undefined

  constructor(url: string, dependencies: MediaDependencies, changed: (state: CallState) => void, sessid?: string) {
    super(dependencies, changed)
    this.#sessid = sessid
    this.begin(url)
  }

  protected snapshot(state: MediaSessionState): CallState { return { ...state, ...(this.#model === undefined ? {} : { model: this.#model }) } }

  protected async start(offer: Record<string, any>): Promise<void> {
    if (!Array.isArray(offer.models) || !offer.models.length) throw new Error("Voice calls are not available for this agent yet.")
    const model = String(offer.models[0])
    const media = await this.capture(offer.iceServers ?? [])
    this.#model = model
    this.change({ phase: "connecting" })
    // The languages the person reads and writes in, the client's own first: a hint for the live model's hearing, so
    // a short sound is not taken for another language's. A client that knows none sends none.
    const languages = typeof navigator === "undefined" ? [] : [...new Set([...(navigator.languages ?? []), navigator.language].filter((code): code is string => typeof code === "string" && code !== ""))].slice(0, 4)
    this.send({ type: "start", model, ...(languages.length === 0 ? {} : { languages }), ...(this.#sessid === undefined ? {} : { sessid: this.#sessid }) })
    await media.offer()
  }

  protected ready(message: Record<string, any>): void { if (typeof message.sessid === "string") callCaptions.begin(message.sessid) }
  protected override caption(side: "heard" | "said", text: string): void { callCaptions.caption(side, text) }
  override close(error?: string): void { callCaptions.end(); super.close(error) }

  protected words(code: string): string {
    if (code === "connection_ended") return "The call connection ended."
    if (code === "connection_unavailable") return "Calls are unavailable on this connection. Please try again."
    if (code === "gemini_ws_1011") return "The voice connection was interrupted. Your conversation is saved; call again to continue."
    if (code === "live_duration_expired") return "Your scheduled call time has ended. Your conversation is saved."
    if (["live_allowance_ended", "budget_exhausted", "budget_reconciliation_required", "grant_expired"].includes(code)) return "The call needs more AI allowance. Check Plan & usage before calling again."
    if (code === "live_unreachable") return "Berry can't reach its Cloud right now. Check your connection and call again."
    if (code === "plan_expired" || code === "plan_required" || code === "account_closed") return "Your plan has ended. Check Plan & usage before calling again."
    if (code === "inference_concurrency_exceeded") return "Berry is busy with other AI requests. Give it a moment and call again."
    if (code === "live_admission_failed") return "The voice service couldn't start this call. Please try again."
    if (code === "live_access_ended") return "Your account access to this call ended. Sign in again if needed."
    if (code === "live_usage_stalled") return "The voice service stopped responding reliably. Your conversation is saved. Please call again."
    if (code === "call_host_closed") return "Your agent ended this call."
    if (code === "model_request_too_large") return "This conversation has grown too long for a call. Your conversation is saved; start a new call to continue."
    if (code === "call_start_failed") return "The voice model could not start. Check your connection and AI allowance, then call again."
    if (code === "call_model_failed") return "The voice model ended the call. Check your AI allowance and try again."
    return "The call connection was interrupted. Please call again."
  }
}
