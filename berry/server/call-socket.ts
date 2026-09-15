import type { WebSocket } from "ws"
import { LiveFault } from "../model.ts"
import type { Call, CallHost } from "../world/call.ts"
import type { MediaPeer, MediaPeers } from "../world/media.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Logger } from "../utils/log.ts"

/** A signaling connection owns media, never a machine head or scheduler. */
export class CallSocket {
  readonly finished: Promise<void>
  readonly #finish: () => void
  readonly #wire: WebSocket
  readonly #host: CallHost
  readonly #media: MediaPeers
  readonly #logger: Logger | undefined
  readonly #began = performance.now()
  readonly #setup: ReturnType<typeof setTimeout>
  readonly #heartbeat: ReturnType<typeof setInterval>
  #alive = true
  #started = false
  #configured = false
  #peer: MediaPeer | undefined
  #call: Call | undefined
  #starting: Promise<Call> | undefined
  #earlyAudio: Uint8Array[] = []
  #earlyBytes = 0
  #signals = Promise.resolve()
  #pending = 0
  #report: Readonly<Record<string, number>> | undefined
  #reportedAt = 0
  #trace: ReturnType<typeof setInterval> | undefined
  #closing: Promise<void> | undefined

  constructor(wire: WebSocket, host: CallHost, media: MediaPeers, logger?: Logger) {
    this.#wire = wire
    this.#host = host
    this.#media = media
    this.#logger = logger
    let finish!: () => void
    this.finished = new Promise(resolve => { finish = resolve })
    this.#finish = finish
    this.#setup = setTimeout(() => { void this.close("call_setup_timeout") }, 45_000)
    this.#setup.unref()
    this.#heartbeat = setInterval(() => {
      if (!this.#alive) { void this.close("call_connection_lost"); return }
      this.#alive = false
      if (wire.readyState === wire.OPEN) wire.ping()
    }, 15_000)
    this.#heartbeat.unref()
    wire.on("pong", () => { this.#alive = true })
    wire.on("close", () => { void this.close() })
    wire.on("error", () => { void this.close("call_connection_lost") })
    wire.on("message", (data, binary) => {
      if (this.#closing) return
      try {
        if (binary || data.toString().length > 65_536) throw new Error("invalid call message")
        this.#receive(parseJson(data.toString()) as Json)
      } catch { void this.close("invalid_call_message") }
    })
    const retire = () => { void this.close("call_host_closed") }
    host.lifetime?.addEventListener("abort", retire, { once: true })
    void this.finished.then(() => host.lifetime?.removeEventListener("abort", retire))
    if (host.lifetime?.aborted) { retire(); return }
    this.#send({ type: "available", models: host.liveModelNames, iceServers: media.iceServers })
  }

  #receive(message: Json): void {
    if (!isJsonObject(message)) throw new Error("invalid call message")
    if (message["type"] === "hangup") { void this.close(); return }
    if (message["type"] === "stats") {
      // The browser's own account of the road: its jitter buffer's concealment and stretching, as numbers alone.
      const entries = Object.entries(message).filter(([key]) => key !== "type")
      if (entries.length > 40 || entries.some(([key, value]) => key.length > 48 || typeof value !== "number" || !Number.isFinite(value))) throw new Error("invalid call stats")
      this.#report = Object.fromEntries(entries) as Record<string, number>
      this.#reportedAt = performance.now()
      return
    }
    if (message["type"] === "start") {
      const model = message["model"], voice = message["voice"]
      if (this.#started || typeof model !== "string" || !this.#host.liveModelNames.includes(model)
        || (voice !== undefined && (typeof voice !== "string" || voice.length < 1 || voice.length > 128))) throw new Error("invalid call start")
      this.#started = true
      this.#peer = this.#media.create({
        onSignal: signal => this.#send({ type: "signal", signal }),
        onAudio: pcm => { if (this.#configured && !this.#closing) this.#call?.input(pcm) },
        onClose: () => { void this.close("call_media_failed") },
      })
      void this.#open(model, voice).catch(() => this.close("call_start_failed"))
      return
    }
    if (message["type"] !== "signal" || !this.#peer || message["signal"] === undefined || ++this.#pending > 64) throw new Error("invalid call signal")
    const peer = this.#peer, signal = message["signal"]
    this.#signals = this.#signals.then(async () => {
      if (!this.#closing) await peer.signal(signal)
    }).catch(() => { void this.close("call_signaling_failed") }).finally(() => { this.#pending-- })
  }

  async #open(model: string, voice: string | undefined): Promise<void> {
    const peer = this.#peer!
    await peer.ready
    if (this.#closing) return
    // Media admission precedes paid inference. The host owns model/account policy.
    this.#starting = Promise.resolve().then(() => this.#host.startCall({ model, ...(voice === undefined ? {} : { voice }), onEvent: event => {
      if (this.#closing) return
      if (event.kind === "end") { void this.close(event.error instanceof LiveFault ? event.error.code : event.error ? "call_model_failed" : undefined, !event.error); return }
      if (event.kind === "cut") { this.#earlyAudio = []; this.#earlyBytes = 0; peer.cut() }
      if (event.kind === "audio") {
        if (this.#configured) peer.write(event.data)
        else if (this.#earlyBytes + event.data.byteLength <= 1_048_576) {
          // Sound before media is ready waits within a bound; beyond it the oldest sound is dropped, never the call.
          this.#earlyAudio.push(event.data.slice())
          this.#earlyBytes += event.data.byteLength
        }
      }
    } }))
    this.#call = await this.#starting
    if (this.#closing) return
    const rates = await this.#call.ready
    if (this.#closing) return
    peer.configure(rates)
    this.#configured = true
    for (const data of this.#earlyAudio) peer.write(data)
    this.#earlyAudio = []
    this.#earlyBytes = 0
    clearTimeout(this.#setup)
    this.#send({ type: "ready", sessid: this.#call.sessid })
    this.#logger?.info("call.ready", { sessid: this.#call.sessid, model, ms: performance.now() - this.#began })
    // Every ten seconds the log carries both sides of the road, so a call that sounded wrong can say where.
    this.#trace = setInterval(() => { if (!this.#closing) this.#logger?.info("call.media", this.#media_()) }, 10_000)
    this.#trace.unref()
  }

  #media_(): Readonly<Record<string, Json>> {
    const peer = this.#peer?.stats?.()
    return { sessid: this.#call?.sessid ?? null, ...(peer === undefined ? {} : { peer }),
      ...(this.#report === undefined ? {} : { browser: this.#report, browserAgeMs: Math.round(performance.now() - this.#reportedAt) }) }
  }

  #send(message: Json): void {
    if (this.#wire.readyState !== this.#wire.OPEN) return
    // A slow signaling reader loses this message, not the call; the heartbeat decides whether the peer is gone.
    if (this.#wire.bufferedAmount > 262_144) return
    this.#wire.send(JSON.stringify(message))
  }

  close(code?: string, drain = false): Promise<void> {
    if (this.#closing) return this.#closing
    // Install the close before invoking callbacks which can synchronously reenter.
    this.#closing = Promise.resolve().then(async () => {
      clearTimeout(this.#setup)
      clearInterval(this.#heartbeat)
      clearInterval(this.#trace)
      const media = this.#media_()
      this.#earlyAudio = []
      this.#earlyBytes = 0
      const cleanup = await Promise.allSettled([
        Promise.resolve().then(async () => (await this.#starting)?.close()),
        Promise.resolve().then(() => this.#peer?.close(drain)),
      ])
      const failed = cleanup.some(result => result.status === "rejected")
      const { sessid: _sessid, ...road } = media
      const fields = { code: code ?? "ended", sessid: this.#call?.sessid, cleanupFailed: failed, ms: performance.now() - this.#began, ...road }
      if (code || failed) this.#logger?.warn("call.end", fields)
      else this.#logger?.info("call.end", fields)
      this.#send({ type: "ended", ...(code === undefined ? {} : { code }) })
      this.#wire.close(1000)
      const timeout = setTimeout(() => this.#wire.terminate(), 1000)
      timeout.unref()
      this.#wire.once("close", () => clearTimeout(timeout))
      this.#finish()
    })
    return this.#closing
  }
}
