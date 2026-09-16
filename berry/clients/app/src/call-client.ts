import type { CallMedia, CallSignal, CallIceServer } from "./call-media-port.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

export type CallState = Readonly<{ phase: "connecting" | "active" | "ended"; error?: string; model?: string }>
export type CallDependencies = Readonly<{
  socket(url: string): Promise<WebSocket>
  media(iceServers: CallIceServer[], send: (signal: CallSignal) => void, fail: (error: Error) => void): Promise<CallMedia>
}>

/** One user gesture owns microphone, media and signaling until terminal cleanup. */
export class CallClient {
  readonly #dependencies: CallDependencies
  readonly #changed: (state: CallState) => void
  readonly #timer: ReturnType<typeof setTimeout>
  #wire: WebSocket | undefined
  #media: CallMedia | undefined
  #ended = false
  #started = false
  #muted = false
  #signals = Promise.resolve()
  #pending = 0
  #reporting: ReturnType<typeof setInterval> | undefined

  constructor(url: string, dependencies: CallDependencies, changed: (state: CallState) => void) {
    this.#dependencies = dependencies; this.#changed = changed
    this.#timer = setTimeout(() => this.close("Could not connect the call. Please try again."), 45_000)
    changed({ phase: "connecting" })
    void this.#connect(url).catch(error => this.close(this.#error(error)))
  }
  async #connect(url: string): Promise<void> {
    const wire = await this.#dependencies.socket(url)
    if (this.#ended) { wire.close(); return }
    this.#wire = wire
    wire.onclose = () => this.close("The call connection ended.")
    wire.onerror = () => this.close("Calls are unavailable on this connection. Please try again.")
    wire.onmessage = event => {
      if (this.#ended) return
      try {
        if (typeof event.data !== "string" || event.data.length > 65_536) throw new Error("Invalid call response")
        const message = parseJson(event.data) as Record<string, any>
        if (message.type === "available" && !this.#started) {
          this.#started = true
          if (!Array.isArray(message.models) || !message.models.length) throw new Error("Voice calls are not available on this machine yet.")
          void this.#start(message.models[0], message.iceServers ?? []).catch(error => this.close(this.#error(error)))
        } else if (message.type === "signal" && this.#media) {
          if (++this.#pending > 64) throw new Error("Call signaling capacity exceeded")
          this.#signals = this.#signals.then(() => this.#ended ? undefined : this.#media!.signal(message.signal)).catch(error => this.close(this.#error(error))).finally(() => { this.#pending-- })
        } else if (message.type === "ready") {
          clearTimeout(this.#timer)
          this.#changed({ phase: "active" })
          // Every ten seconds the browser tells the machine what its jitter buffer did, for the call's log.
          this.#reporting = setInterval(() => {
            void this.#media?.stats?.().then(stats => { if (!this.#ended && Object.keys(stats).length) this.#send({ type: "stats", ...stats }) }).catch(() => {})
          }, 10_000)
        } else if (message.type === "ended") this.close(message.code ? this.#code(message.code) : undefined)
        else throw new Error("Unexpected call response")
      } catch (error) { this.close(this.#error(error)) }
    }
  }
  async #start(model: string, iceServers: CallIceServer[]): Promise<void> {
    const media = await this.#dependencies.media(iceServers, signal => this.#send({ type: "signal", signal }), error => this.close(this.#error(error)))
    if (this.#ended) { media.close(); return }
    this.#media = media
    media.mute(this.#muted)
    this.#changed({ phase: "connecting", model })
    this.#send({ type: "start", model })
    await media.offer()
  }
  #send(value: unknown): void {
    if (!this.#ended && this.#wire?.readyState === 1) this.#wire.send(JSON.stringify(value))
  }
  mute(muted: boolean): void { this.#muted = muted; this.#media?.mute(muted) }
  close(error?: string): void {
    if (this.#ended) return
    this.#send({ type: "hangup" })
    this.#ended = true
    clearTimeout(this.#timer)
    clearInterval(this.#reporting)
    this.#media?.close()
    if (this.#wire) { this.#wire.onclose = null; this.#wire.onerror = null; this.#wire.onmessage = null; this.#wire.close() }
    this.#changed({ phase: "ended", ...(error ? { error } : {}) })
  }
  #error(error: unknown): string {
    if (error instanceof Error && ["NotAllowedError", "PermissionDeniedError"].includes(error.name)) return "Allow microphone access in system settings to call Berry."
    if (error instanceof Error && error.name === "NotFoundError") return "No microphone was found. Connect one and try again."
    return error instanceof Error ? error.message : "Could not start the call. Please try again."
  }
  #code(code: string): string {
    if (code === "gemini_ws_1011") return "The voice connection was interrupted. Your conversation is saved; call again to continue."
    if (code === "live_duration_expired") return "Your scheduled call time has ended. Your conversation is saved."
    if (["live_allowance_ended", "budget_exhausted", "budget_reconciliation_required", "grant_expired"].includes(code)) return "The call needs more AI allowance. Check Plan & usage before calling again."
    if (code === "live_unreachable") return "Berry can't reach its Cloud right now. Check your connection and call again."
    if (code === "plan_expired" || code === "account_closed") return "Your plan has ended. Check Plan & usage before calling again."
    if (code === "inference_concurrency_exceeded") return "Berry is busy with other AI requests. Give it a moment and call again."
    if (code === "live_admission_failed") return "The voice service couldn't start this call. Please try again."
    if (code === "live_access_ended") return "Your account access to this call ended. Sign in again if needed."
    if (code === "live_usage_stalled") return "The voice service stopped responding reliably. Your conversation is saved. Please call again."
    if (code === "call_host_closed") return "The machine closed this call."
    if (code === "call_start_failed") return "The voice model could not start. Check your connection and AI allowance, then call again."
    if (code === "call_model_failed") return "The voice model ended the call. Check your AI allowance and try again."
    return "The call connection was interrupted. Please call again."
  }
}
