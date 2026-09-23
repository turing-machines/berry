import { monitorEventLoopDelay } from "node:perf_hooks"
import type { WebSocket } from "ws"
import { LiveFault, type LiveEvent } from "../model.ts"
import type { AudioSource, MediaPeer, MediaPeers } from "../world/media.ts"
import type { MediaSession } from "../world/media-session.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Logger } from "../utils/log.ts"

/** Below this a frame holds no speech a recognizer can hear: a room's floor sits near -60 dBFS, speech well above -45. */
const QUIET_DBFS = -55

/** A PCM16 frame's RMS level in whole dBFS, -100 for digital silence. */
const level = (pcm: Uint8Array): number => {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength), count = pcm.byteLength >> 1
  let energy = 0
  for (let index = 0; index < count; index++) energy += view.getInt16(index * 2, true) ** 2
  return count === 0 || energy === 0 ? -100 : Math.max(-100, Math.round(10 * Math.log10(energy / count / 32768 ** 2)))
}

/** A signaling connection owns media, never a machine head or scheduler. What the road serves, a call with a
 * live model or a recording, is the subclass's: it greets, reads the start line into a request, asks its host
 * for the owner and names that owner when ready. The road itself, the heartbeat, the sound before the road is
 * ready, the reports and the end are one law here. */
export abstract class MediaSocket<S extends MediaSession, R> {
  readonly finished: Promise<void>
  readonly #finish: () => void
  readonly #wire: WebSocket
  readonly #media: MediaPeers
  readonly #logger: Logger | undefined
  readonly #began = performance.now()
  readonly #setup: ReturnType<typeof setTimeout>
  readonly #heartbeat: ReturnType<typeof setInterval>
  #alive = true
  #started = false
  #configured = false
  #peer: MediaPeer | undefined
  #session: S | undefined
  #starting: Promise<S> | undefined
  #earlyAudio: Uint8Array[] = []
  #earlyBytes = 0
  #signals = Promise.resolve()
  #pending = 0
  #report: Readonly<Record<string, number>> | undefined
  #reportedAt = 0
  #trace: ReturnType<typeof setInterval> | undefined
  /** Each 20 ms frame of sound the road delivered, by its level in whole dBFS, per source, since the last report. */
  #levels = new Map<AudioSource, number[]>()
  #closing: Promise<void> | undefined

  /** The kind names the codes and the log lines: `call_setup_timeout`, `recording.ready`. */
  protected abstract readonly kind: "call" | "recording"
  /** The code an owner's own failure ends the session with. */
  protected abstract readonly failureCode: string
  /** What this socket offers, said first on the wire beside the ICE servers. */
  protected abstract greeting(): Readonly<Record<string, unknown>>
  /** The start line read into a request, or a throw for one that is no start. */
  protected abstract request(message: Readonly<Record<string, Json>>): R
  /** The owner, from the host: media admission precedes it, so the host owns model and account policy. */
  protected abstract begin(request: R, onEvent: (event: LiveEvent) => void): S | Promise<S>
  /** How the ready line and the log name the owner. */
  protected abstract identity(session: S): Readonly<Record<string, string>>

  constructor(wire: WebSocket, media: MediaPeers, lifetime: AbortSignal | undefined, logger?: Logger) {
    this.#wire = wire
    this.#media = media
    this.#logger = logger
    let finish!: () => void
    this.finished = new Promise(resolve => { finish = resolve })
    this.#finish = finish
    this.#setup = setTimeout(() => { void this.close(`${this.kind}_setup_timeout`) }, 45_000)
    this.#setup.unref()
    this.#heartbeat = setInterval(() => {
      if (!this.#alive) { void this.close(`${this.kind}_connection_lost`); return }
      this.#alive = false
      if (wire.readyState === wire.OPEN) wire.ping()
    }, 15_000)
    this.#heartbeat.unref()
    wire.on("pong", () => { this.#alive = true })
    wire.on("close", () => { void this.close() })
    wire.on("error", () => { void this.close(`${this.kind}_connection_lost`) })
    wire.on("message", (data, binary) => {
      if (this.#closing) return
      try {
        if (binary || data.toString().length > 65_536) throw new Error("invalid media message")
        this.#receive(parseJson(data.toString()) as Json)
      } catch { void this.close(`invalid_${this.kind}_message`) }
    })
    const retire = () => { void this.close(`${this.kind}_host_closed`) }
    lifetime?.addEventListener("abort", retire, { once: true })
    void this.finished.then(() => lifetime?.removeEventListener("abort", retire))
    if (lifetime?.aborted) retire()
  }

  protected get iceServers(): MediaPeers["iceServers"] { return this.#media.iceServers }

  /** The subclass greets once it stands: the first line on the wire is what this socket offers. */
  protected greet(): void {
    if (this.#closing) return
    this.#send({ type: "available", ...this.greeting(), iceServers: this.#media.iceServers } as Json)
  }

  #receive(message: Json): void {
    if (!isJsonObject(message)) throw new Error("invalid media message")
    if (message["type"] === "hangup") { void this.close(); return }
    if (message["type"] === "stats") {
      // The browser's own account of the road: its jitter buffer's concealment and stretching, as numbers alone.
      const entries = Object.entries(message).filter(([key]) => key !== "type")
      if (entries.length > 40 || entries.some(([key, value]) => key.length > 48 || typeof value !== "number" || !Number.isFinite(value))) throw new Error("invalid media stats")
      this.#report = Object.fromEntries(entries) as Record<string, number>
      this.#reportedAt = performance.now()
      return
    }
    if (message["type"] === "start") {
      if (this.#started) throw new Error("invalid media start")
      const request = this.request(message)
      this.#started = true
      this.#peer = this.#media.create({
        onSignal: signal => this.#send({ type: "signal", signal }),
        onAudio: (pcm, source) => {
          if (!this.#configured || this.#closing) return
          const levels = this.#levels.get(source) ?? []
          if (levels.length < 4096) levels.push(level(pcm))
          this.#levels.set(source, levels)
          this.#session?.input(pcm, source)
        },
        onClose: () => { void this.close(`${this.kind}_media_failed`) },
      })
      void this.#open(request).catch(error => {
        // A reviewed fault travels as its own code; any other cause stays in the log under the kind's start failure.
        this.#logger?.warn(`${this.kind}.start_failed`, { error: error instanceof Error ? error.message : String(error) })
        return this.close(error instanceof LiveFault ? error.code : `${this.kind}_start_failed`)
      })
      return
    }
    if (message["type"] !== "signal" || !this.#peer || message["signal"] === undefined || ++this.#pending > 64) throw new Error("invalid media signal")
    const peer = this.#peer, signal = message["signal"]
    this.#signals = this.#signals.then(async () => {
      if (!this.#closing) await peer.signal(signal)
    }).catch(() => { void this.close(`${this.kind}_signaling_failed`) }).finally(() => { this.#pending-- })
  }

  async #open(request: R): Promise<void> {
    const peer = this.#peer!
    await peer.ready
    if (this.#closing) return
    const onEvent = (event: LiveEvent): void => {
      if (this.#closing) return
      if (event.kind === "end") { void this.close(event.error instanceof LiveFault ? event.error.code : event.error ? this.failureCode : undefined, !event.error); return }
      if (event.kind === "cut") { this.#earlyAudio = []; this.#earlyBytes = 0; peer.cut() }
      if (event.kind === "caption") this.#send({ type: "caption", side: event.side, text: event.text })
      if (event.kind === "audio") {
        if (this.#configured) peer.write(event.data)
        else if (this.#earlyBytes + event.data.byteLength <= 1_048_576) {
          // Sound before media is ready waits within a bound; beyond it the oldest sound is dropped, never the session.
          this.#earlyAudio.push(event.data.slice())
          this.#earlyBytes += event.data.byteLength
        }
      }
    }
    // Media admission precedes paid inference. The host owns model/account policy.
    this.#starting = Promise.resolve().then(() => this.begin(request, onEvent))
    this.#session = await this.#starting
    if (this.#closing) return
    const rates = await this.#session.ready
    if (this.#closing) return
    peer.configure(rates)
    this.#configured = true
    for (const data of this.#earlyAudio) peer.write(data)
    this.#earlyAudio = []
    this.#earlyBytes = 0
    clearTimeout(this.#setup)
    const identity = this.identity(this.#session)
    this.#send({ type: "ready", ...identity })
    this.#logger?.info(`${this.kind}.ready`, { ...identity, ms: performance.now() - this.#began })
    // Every ten seconds the log carries both sides of the road, so a session that sounded wrong can say where.
    this.#trace = setInterval(() => { if (!this.#closing) this.#logger?.info(`${this.kind}.media`, this.#road()) }, 10_000)
    this.#trace.unref()
  }

  readonly #loop = (() => { const held = monitorEventLoopDelay({ resolution: 20 }); held.enable(); return held })()

  #road(): Readonly<Record<string, Json>> {
    const peer = this.#peer?.stats?.()
    // The machine's own loop, the thread every sound passes on its way to the model: the media worker's clock does
    // not see it stall, and a stall is what turns a steady microphone into a burst (desktop 2026-09-19: a call was
    // closed upstream with no cause in this log while the worker's loop read a steady 16 ms).
    const loop = { maxMs: Math.round(this.#loop.max / 1e6), p99Ms: Math.round(this.#loop.percentile(99) / 1e6) }
    this.#loop.reset()
    // What the microphone gave, as the machine received it: a transcript that lost speech the road carried whole
    // could not say whether the device had delivered silence (desktop 2026-09-23: 16 s windows of a cast missing,
    // every packet received, the speech pipeline whole on the same speech offline).
    const summary = (levels: number[]) => {
      levels.sort((a, b) => a - b)
      const at = (share: number) => levels[Math.min(levels.length - 1, Math.floor(levels.length * share))]!
      return { frames: levels.length, p10Dbfs: at(0.1), p50Dbfs: at(0.5), p90Dbfs: at(0.9), maxDbfs: levels[levels.length - 1]!, quiet: levels.filter(value => value < QUIET_DBFS).length }
    }
    const input = this.#levels.size === 0 ? undefined : Object.fromEntries([...this.#levels].filter(([, levels]) => levels.length > 0).map(([source, levels]) => [source, summary(levels)]))
    this.#levels = new Map()
    return { ...(this.#session === undefined ? {} : this.identity(this.#session)), ...(peer === undefined ? {} : { peer }), ...(input === undefined ? {} : { input }), loop,
      ...(this.#report === undefined ? {} : { browser: this.#report, browserAgeMs: Math.round(performance.now() - this.#reportedAt) }) }
  }

  #send(message: Json): void {
    if (this.#wire.readyState !== this.#wire.OPEN) return
    // A slow signaling reader loses this message, not the session; the heartbeat decides whether the peer is gone.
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
      const road = this.#road()
      this.#loop.disable()
      this.#earlyAudio = []
      this.#earlyBytes = 0
      const cleanup = await Promise.allSettled([
        // An owner that never began has nothing to close; its refusal was the start's own failure.
        Promise.resolve().then(async () => (await this.#starting?.catch(() => undefined))?.close()),
        Promise.resolve().then(() => this.#peer?.close(drain)),
      ])
      const failed = cleanup.some(result => result.status === "rejected")
      const fields = { code: code ?? "ended", cleanupFailed: failed, ms: performance.now() - this.#began, ...road }
      if (code || failed) this.#logger?.warn(`${this.kind}.end`, fields)
      else this.#logger?.info(`${this.kind}.end`, fields)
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
