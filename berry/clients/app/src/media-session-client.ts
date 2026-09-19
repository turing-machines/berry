import type { CallMedia, CallSignal, CallIceServer, CaptureProfile } from "./call-media-port.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

export type MediaSessionPhase = "connecting" | "active" | "ended"
export type MediaSessionState = Readonly<{ phase: MediaSessionPhase; error?: string }>
export type MediaDependencies = Readonly<{
  socket(url: string): Promise<WebSocket>
  media(iceServers: CallIceServer[], send: (signal: CallSignal) => void, fail: (error: Error) => void, capture: CaptureProfile): Promise<CallMedia>
}>

/** One user gesture owns microphone, media and signaling until terminal cleanup. What stands at the other end of
 * the road, a live model or a recording, is the subclass's: it reads the offer, says how to start, reads the ready
 * line, and gives the person the words for every ending. */
export abstract class MediaSessionClient<State extends MediaSessionState = MediaSessionState> {
  abstract readonly kind: "call" | "recording"
  /** The words of the row: its title while it lasts, while it is set up, and on the button that ends it. */
  abstract readonly title: string
  abstract readonly connectingWords: string
  abstract readonly stopLabel: string
  /** How this kind takes the microphone. */
  abstract readonly captureProfile: CaptureProfile
  readonly #dependencies: MediaDependencies
  readonly #changed: (state: State) => void
  #timer: ReturnType<typeof setTimeout> | undefined
  #wire: WebSocket | undefined
  #media: CallMedia | undefined
  #ended = false
  #started = false
  #muted = false
  #signals = Promise.resolve()
  #pending = 0
  #reporting: ReturnType<typeof setInterval> | undefined

  constructor(dependencies: MediaDependencies, changed: (state: State) => void) {
    this.#dependencies = dependencies
    this.#changed = changed
  }

  /** The state as the subclass sees it: the phase, plus what it knows, a model or a recording. */
  protected abstract snapshot(state: MediaSessionState): State
  /** What to do with the offer: throw when it offers nothing for this kind, else capture and send the start. */
  protected abstract start(offer: Record<string, any>): Promise<void>
  /** What the ready line says beyond readiness. */
  protected abstract ready(message: Record<string, any>): void
  /** A side's words the record does not hold yet; a kind that shows none lets them pass. */
  protected caption(_side: "heard" | "said", _text: string): void {}
  /** The person's words for a code the machine ended the session with. */
  protected abstract words(code: string): string
  /** The person's words when nothing answered in time, and when the microphone is denied. */
  protected abstract readonly setupFailure: string
  protected abstract readonly microphoneWords: string

  /** The subclass begins once it stands: the first state is said, and the wire is dialed. */
  protected begin(url: string): void {
    this.#timer = setTimeout(() => this.close(this.setupFailure), 45_000)
    this.change({ phase: "connecting" })
    void this.#connect(url).catch(error => this.close(this.error(error)))
  }

  protected change(state: MediaSessionState): void { this.#changed(this.snapshot(state)) }
  protected get ended(): boolean { return this.#ended }

  async #connect(url: string): Promise<void> {
    const wire = await this.#dependencies.socket(url)
    if (this.#ended) { wire.close(); return }
    this.#wire = wire
    wire.onclose = () => this.close(this.words("connection_ended"))
    wire.onerror = () => this.close(this.words("connection_unavailable"))
    wire.onmessage = event => {
      if (this.#ended) return
      try {
        if (typeof event.data !== "string" || event.data.length > 65_536) throw new Error("Invalid response")
        const message = parseJson(event.data) as Record<string, any>
        if (message.type === "available" && !this.#started) {
          this.#started = true
          void this.start(message).catch(error => this.close(this.error(error)))
        } else if (message.type === "signal" && this.#media) {
          if (++this.#pending > 64) throw new Error("Signaling capacity exceeded")
          this.#signals = this.#signals.then(() => this.#ended ? undefined : this.#media!.signal(message.signal)).catch(error => this.close(this.error(error))).finally(() => { this.#pending-- })
        } else if (message.type === "ready") {
          clearTimeout(this.#timer)
          this.ready(message)
          this.change({ phase: "active" })
          // Every ten seconds the browser tells the machine what its jitter buffer did, for the session's log.
          this.#reporting = setInterval(() => {
            void this.#media?.stats?.().then(stats => { if (!this.#ended && Object.keys(stats).length) this.send({ type: "stats", ...stats }) }).catch(() => {})
          }, 10_000)
        } else if (message.type === "caption") {
          if ((message.side === "heard" || message.side === "said") && typeof message.text === "string") this.caption(message.side, message.text)
        } else if (message.type === "ended") this.close(message.code ? this.words(message.code) : undefined)
        else throw new Error("Unexpected response")
      } catch (error) { this.close(this.error(error)) }
    }
  }

  /** The microphone, taken once the offer is read; its signals go up the wire, its failure ends the session. */
  protected async capture(iceServers: CallIceServer[]): Promise<CallMedia> {
    const media = await this.#dependencies.media(iceServers, signal => this.send({ type: "signal", signal }), error => this.close(this.error(error)), this.captureProfile)
    if (this.#ended) { media.close(); throw new Error("ended") }
    this.#media = media
    media.mute(this.#muted)
    return media
  }

  protected send(value: unknown): void {
    if (!this.#ended && this.#wire?.readyState === 1) this.#wire.send(JSON.stringify(value))
  }

  mute(muted: boolean): void { this.#muted = muted; this.#media?.mute(muted) }

  close(error?: string): void {
    if (this.#ended) return
    this.send({ type: "hangup" })
    this.#ended = true
    clearTimeout(this.#timer)
    clearInterval(this.#reporting)
    this.#media?.close()
    if (this.#wire) { this.#wire.onclose = null; this.#wire.onerror = null; this.#wire.onmessage = null; this.#wire.close() }
    this.change({ phase: "ended", ...(error ? { error } : {}) })
  }

  protected error(error: unknown): string {
    if (error instanceof Error && ["NotAllowedError", "PermissionDeniedError"].includes(error.name)) return this.microphoneWords
    if (error instanceof Error && error.name === "NotFoundError") return "No microphone was found. Connect one and try again."
    if (error instanceof Error && error.message === "ended") return this.setupFailure
    return error instanceof Error ? error.message : this.setupFailure
  }
}
