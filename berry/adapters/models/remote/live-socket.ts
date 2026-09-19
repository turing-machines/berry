import { randomUUID } from "node:crypto"
import type WebSocket from "ws"
import type { Context, LiveOptions, LiveSession } from "../../../model.ts"
import { LiveFault, languageCodes } from "../../../model.ts"
import { encodeLive, decodeLive } from "./live-codec.ts"

export type LiveOpener = (operation: string, model: string, options: LiveOptions) => Promise<LiveSession>

/** One bounded wire owns one remote Model, never a Machine or a tool executor. */
export class LiveSessionSocket {
  readonly #wire: WebSocket
  readonly #lifetime = new AbortController()
  readonly #timer: ReturnType<typeof setTimeout>
  readonly #heartbeat: ReturnType<typeof setInterval>
  #session: LiveSession | undefined
  #opened = false
  #generation: Readonly<{ id: unknown; controller: AbortController }> | undefined
  #ready = false
  #early: unknown[] = []
  #earlyBytes = 0
  #alive = true
  // Sound is admitted by a bucket that refills a little faster than real time and holds ten seconds: a client whose
  // loop stalled sends its backlog in one burst, and that is the same sound late, never a flood. Sound beyond the
  // bucket is dropped and said in the trace; it never ends a call (desktop 2026-09-19: a call was closed as
  // invalid_live_message with no input on its line, the one check a quiet line can fail being two seconds of sound
  // within one).
  #audioAllowance: number | undefined
  #audioAt = performance.now()
  #audioDropped = { bytes: 0, frames: 0, saidAt: Number.NEGATIVE_INFINITY }

  constructor(wire: WebSocket, open: LiveOpener) {
    this.#wire = wire
    this.#timer = setTimeout(() => this.close("live_setup_timeout"), 30_000)
    this.#heartbeat = setInterval(() => {
      if (!this.#alive) { this.close("live_connection_lost"); return }
      this.#alive = false
      wire.ping()
    }, 15_000)
    this.#heartbeat.unref()
    wire.on("pong", () => { this.#alive = true })
    wire.on("close", () => this.close())
    wire.on("error", () => this.close("live_connection_failed"))
    wire.on("message", (data, binary) => {
      if (this.#lifetime.signal.aborted) return
      try {
        if (binary) throw new Error("invalid live message")
        const message = decodeLive(data.toString()) as Record<string, any>
        if (message.type === "open" && !this.#opened) {
          if (typeof message.operation !== "string" || message.operation.length > 128 || typeof message.model !== "string" || message.model.length > 128
            || message.voice !== undefined && (typeof message.voice !== "string" || message.voice.length > 128)
            || message.maxDurationMs !== undefined && (!Number.isSafeInteger(message.maxDurationMs) || message.maxDurationMs < 1000 || message.maxDurationMs > 1_800_000)) throw new Error("invalid live start")
          this.#opened = true
          this.#context(message.context)
          void open(message.operation, message.model, { context: message.context, signal: this.#lifetime.signal,
            ...(message.voice === undefined ? {} : { voice: message.voice }), ...(message.maxDurationMs === undefined ? {} : { maxDurationMs: message.maxDurationMs }),
            // A hint, never a condition: codes that are not well formed are left out.
            ...(languageCodes(message.languages) === undefined ? {} : { languages: languageCodes(message.languages)! }),
            onInput: (text, heard) => {
              const id = `live:${randomUUID()}`
              this.#event({ type: "input", id, text, ...(heard?.passage === true ? { passage: true } : {}) })
              return id
            },
            onEvent: event => {
              if (event.kind === "end") { this.close(event.error instanceof LiveFault ? event.error.code : event.error ? "live_provider_failed" : undefined); return }
              // Financial authority consumes native usage before this projection.
              this.#event({ type: "event", event })
            },
          }).then(session => {
            if (this.#lifetime.signal.aborted) { session.close(); return }
            this.#session = session
            clearTimeout(this.#timer)
            this.#send({ type: "ready", rate: session.rate })
            this.#ready = true
            for (const event of this.#early) this.#send(event)
            this.#early = []
            this.#earlyBytes = 0
          }).catch(error => this.close(error instanceof LiveFault ? error.code : "live_admission_failed"))
        } else if (message.type === "audio" && this.#session && message.data instanceof Uint8Array) {
          const now = performance.now(), second = this.#session.rate.input * 2
          this.#audioAllowance = Math.min(second * 10, (this.#audioAllowance ?? second * 10) + (now - this.#audioAt) / 1000 * second * 1.25)
          this.#audioAt = now
          if (message.data.length % 2 === 0 && message.data.length <= this.#audioAllowance) {
            this.#audioAllowance -= message.data.length
            this.#session.input(message.data)
          } else {
            this.#audioDropped.bytes += message.data.length
            this.#audioDropped.frames += 1
            if (now - this.#audioDropped.saidAt >= 5000) {
              this.#event({ type: "event", event: { kind: "trace", event: "audio_dropped", data: { bytes: this.#audioDropped.bytes, frames: this.#audioDropped.frames, odd: message.data.length % 2 === 1 } } })
              this.#audioDropped = { bytes: 0, frames: 0, saidAt: now }
            }
          }
        } else if (message.type === "generate" && this.#session) {
          // A context the socket cannot admit fails its own generation, as any failed generation does: the call stays.
          try { this.#context(message.context) } catch { this.#send({ type: "generation", id: message.id, error: "invalid_live_context" }); return }
          // A generation still running is replaced by the next one; a race is never a hangup.
          this.#generation?.controller.abort(new Error("live generation replaced"))
          const generation = { id: message.id, controller: new AbortController() }
          this.#generation = generation
          void this.#session.generate(message.context, AbortSignal.any([this.#lifetime.signal, generation.controller.signal]), message.options).then(value => {
            if (this.#generation !== generation) return
            this.#generation = undefined
            this.#send({ type: "generation", id: generation.id, value })
          }, error => {
            // A failed or cancelled generation is its caller's outcome; the session and the wire stay up.
            if (this.#generation !== generation) return
            this.#generation = undefined
            this.#send({ type: "generation", id: generation.id, error: error instanceof LiveFault ? error.code : "live_generation_failed" })
          })
        } else if (message.type === "cancel") {
          if (this.#generation && (message.id === undefined || message.id === this.#generation.id)) {
            this.#generation.controller.abort(new Error("live generation cancelled"))
            this.#generation = undefined
          }
        } else throw new Error(`unexpected live message: ${String(message.type).slice(0, 40)}`)
      } catch (error) {
        // The reason reaches the client's log before the wire closes: a call that ended this way is read from it.
        try { this.#send({ type: "event", event: { kind: "trace", event: "socket_refused", data: { reason: (error instanceof Error ? error.message : String(error)).slice(0, 200) } } }) } catch { /* The wire may be gone. */ }
        this.close("invalid_live_message")
      }
    })
  }

  #context(value: unknown): asserts value is Context {
    const context = value as Context | null
    if (!context || typeof context.request !== "string" || typeof context.system !== "string" || !Array.isArray(context.messages) || !Array.isArray(context.tools) || !Array.isArray(context.addresses)
      || context.messages.length > 4096 || context.tools.length > 256 || context.addresses.length > 16384) throw new Error("invalid live context")
  }
  #event(value: unknown): void {
    if (this.#ready) this.#send(value)
    else {
      this.#earlyBytes += Buffer.byteLength(encodeLive(value))
      if (this.#early.length >= 64 || this.#earlyBytes > 1_048_576) { this.close("live_setup_capacity_exceeded"); return }
      this.#early.push(value)
    }
  }
  #send(value: unknown): void {
    if (this.#lifetime.signal.aborted) return
    if (this.#wire.readyState !== this.#wire.OPEN || this.#wire.bufferedAmount > 8 * 1024 * 1024) { this.close("live_consumer_too_slow"); return }
    this.#wire.send(encodeLive(value))
  }
  close(code?: string): void {
    if (this.#lifetime.signal.aborted) return
    if (code && this.#wire.readyState === this.#wire.OPEN) this.#wire.send(encodeLive({ type: "error", code }))
    this.#lifetime.abort()
    clearTimeout(this.#timer)
    clearInterval(this.#heartbeat)
    this.#early = []
    this.#session?.close()
    this.#wire.close()
    const timeout = setTimeout(() => this.#wire.terminate(), 1000)
    timeout.unref()
    this.#wire.once("close", () => clearTimeout(timeout))
  }
}
