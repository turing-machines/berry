import { Worker } from "node:worker_threads"
import type { Json } from "../../utils/json.ts"
import { AUDIO_SOURCES, type AudioRates, type AudioSource, type IceServer, type MediaPeer, type MediaPeerOptions, type MediaPeers } from "../../world/media.ts"
import type { WebRtcOptions } from "./webrtc-road.ts"

export type { WebRtcOptions } from "./webrtc-road.ts"

export class WebRtcPeers implements MediaPeers {
  readonly #ice: () => readonly IceServer[]
  readonly #options: WebRtcOptions
  constructor(options: WebRtcOptions = {}, ice?: () => readonly IceServer[]) {
    const setupMs = options.setupMs ?? 20_000
    if (!Number.isSafeInteger(setupMs) || setupMs < 1 || setupMs > 60_000) throw new Error("WebRTC setup must be bounded to at most 60 seconds")
    if (options.portRange && (!options.portRange.every(value => Number.isInteger(value) && value >= 1024 && value <= 65535) || options.portRange[0] >= options.portRange[1])) throw new Error("invalid WebRTC UDP port range")
    this.#ice = ice ?? (() => options.iceServers ?? [])
    this.#options = { ...options, setupMs }
    this.iceServers
  }
  get iceServers(): readonly IceServer[] {
    return Object.freeze(this.#ice().map(server => {
      if (!/^(stun|turn|turns):\S+$/.test(server.urls)) throw new Error("invalid ICE server URL")
      return Object.freeze({ ...server })
    }))
  }
  create(options: MediaPeerOptions): MediaPeer { return new WebRtcPeer({ ...this.#options, iceServers: this.iceServers }, options) }
}

type Reply = Readonly<{ resolve: () => void; reject: (error: Error) => void }>

/** The machine's side of the media road: a worker thread runs the road (webrtc-road.ts), this hands it PCM and
 * signals and hears back what came in. A pause of the machine's loop reaches the worker as late PCM, which its
 * ring absorbs, and never as a late playout tick. Idle machines share the interface without a thread or a voice
 * stack: the worker starts with the first call and ends with it. */
class WebRtcPeer implements MediaPeer {
  readonly ready: Promise<void>
  readonly #worker: Worker
  readonly #events: MediaPeerOptions
  readonly #resolve: () => void
  readonly #reject: (error: Error) => void
  readonly #replies = new Map<number, Reply>()
  #next = 1
  #stats: Readonly<Record<string, number>> = {}
  #stopped = false
  #exited = false
  #closing: Promise<void> | undefined

  constructor(config: WebRtcOptions, events: MediaPeerOptions) {
    this.#events = events
    let resolve!: () => void, reject!: (error: Error) => void
    this.ready = new Promise((accept, refuse) => { resolve = accept; reject = refuse })
    void this.ready.catch(() => undefined)
    this.#resolve = resolve
    this.#reject = reject
    // Node 24 runs the source worker as TypeScript and the packaged one as JavaScript; the parent's CLI modes do not
    // describe a file-backed worker.
    this.#worker = new Worker(new URL(`./webrtc-worker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url), { execArgv: [], workerData: config, resourceLimits: { maxOldGenerationSizeMb: 256 } })
    this.#worker.on("message", (value: Readonly<{ kind: string; id?: number; message?: Json | string; pcm?: ArrayBuffer; source?: AudioSource; value?: Record<string, number> }>) => {
      if (this.#stopped && value.kind !== "done" && value.kind !== "failed" && value.kind !== "stats") return
      try {
        if (value.kind === "ready") this.#resolve()
        else if (value.kind === "signal") events.onSignal(value.message as Json)
        else if (value.kind === "audio" && value.pcm !== undefined && value.source !== undefined && AUDIO_SOURCES.includes(value.source)) events.onAudio(new Uint8Array(value.pcm), value.source)
        else if (value.kind === "stats" && value.value !== undefined) this.#stats = value.value
        else if (value.kind === "done" && value.id !== undefined) { this.#replies.get(value.id)?.resolve(); this.#replies.delete(value.id) }
        else if (value.kind === "failed" && value.id !== undefined) { this.#replies.get(value.id)?.reject(new Error(typeof value.message === "string" ? value.message : "media transport failed")); this.#replies.delete(value.id) }
        else if (value.kind === "close") this.#fail(new Error(typeof value.message === "string" ? value.message : "media transport failed"))
      } catch (error) { this.#fail(error) }
    })
    this.#worker.on("error", error => this.#fail(error))
    this.#worker.on("exit", () => {
      this.#exited = true
      for (const reply of this.#replies.values()) reply.reject(new Error("media peer is closed"))
      this.#replies.clear()
      if (!this.#stopped) this.#fail(new Error("media worker exited"))
    })
  }

  #ask(value: Readonly<Record<string, unknown>>, transfer: readonly ArrayBuffer[] = []): Promise<void> {
    if (this.#exited) return Promise.reject(new Error("media peer is closed"))
    const id = this.#next++
    return new Promise<void>((resolve, reject) => {
      this.#replies.set(id, { resolve, reject })
      this.#worker.postMessage({ ...value, id }, [...transfer])
    })
  }

  signal(message: Json): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error("media peer is closed"))
    return this.#ask({ kind: "signal", message })
  }

  configure(rates: AudioRates): void {
    if (this.#stopped) throw new Error("media rates can be configured once on an open peer")
    this.#worker.postMessage({ kind: "configure", rates })
  }

  write(pcm16: Uint8Array): void {
    if (this.#stopped) throw new Error("media peer is not ready for audio")
    const copy = pcm16.slice()
    this.#worker.postMessage({ kind: "write", pcm: copy.buffer }, [copy.buffer])
  }

  cut(): void { if (!this.#stopped) this.#worker.postMessage({ kind: "cut" }) }

  stats(): Readonly<Record<string, number>> { return this.#stats }

  #fail(cause: unknown): void {
    if (this.#stopped) return
    const error = cause instanceof Error ? cause : new Error("media transport failed")
    this.#reject(error)
    void this.close().catch(() => undefined)
    try { this.#events.onClose(error) } catch { /* Failure cannot retain the thread. */ }
  }

  close(drain = false): Promise<void> {
    if (this.#closing) return this.#closing
    this.#stopped = true
    this.#reject(new Error("media peer is closed"))
    this.#closing = (async () => {
      if (!this.#exited) {
        // Join the worker's exit, not just its close receipt: native certificate
        // generation can still be draining after the media sockets close.
        const exited = new Promise<void>(resolve => this.#worker.once("exit", () => resolve()))
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, 4000); timer.unref() })
        void this.#ask({ kind: "close", drain }).catch(() => undefined)
        try { await Promise.race([exited, timeout]) } finally { clearTimeout(timer) }
      }
      if (!this.#exited) await this.#worker.terminate().catch(() => undefined)
    })()
    return this.#closing
  }
}
