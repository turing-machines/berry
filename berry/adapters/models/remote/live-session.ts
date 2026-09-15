import { randomUUID } from "node:crypto"
import WebSocket from "ws"
import type { Context, Generation, GenerationOptions, LiveEvent, LiveOptions, LiveSession } from "../../../model.ts"
import { LiveFault } from "../../../model.ts"
import { decodeLive, encodeLive } from "./live-codec.ts"
import { LiveIngress } from "../live-ingress.ts"

/** Remote Model transport. Graph input occurrences remain owned by its caller. */
export class RemoteLiveSession implements LiveSession {
  readonly rate: LiveSession["rate"]
  readonly #wire: WebSocket
  readonly #options: LiveOptions
  readonly #occurrences = new Map<string, string>()
  readonly #abort: () => void
  #pending: { resolve(value: Generation): void; reject(error: Error): void; release(): void } | undefined
  #ended = false

  private constructor(wire: WebSocket, rate: LiveSession["rate"], options: LiveOptions) {
    this.#wire = wire
    this.rate = rate
    this.#options = options
    this.#abort = () => this.close()
    options.signal?.addEventListener("abort", this.#abort, { once: true })
    const ingress = new LiveIngress(error => this.#end(error))
    wire.on("message", (data, binary) => ingress.push(Buffer.byteLength(data.toString()), async () => {
      if (this.#ended) return
      try {
        if (binary) throw new Error("unexpected live binary message")
        const message = decodeLive(data.toString()) as Record<string, any>
        if (message.type === "input" && typeof message.text === "string" && typeof message.id === "string") {
          if (this.#occurrences.size >= 4096) throw new Error("live input capacity exceeded")
          const address = await options.onInput(message.text)
          if (this.#ended) return
          this.#occurrences.set(address, message.id)
        } else if (message.type === "event") {
          const event = message.event as LiveEvent
          if (event.kind === "end") this.#end(message.error ? new Error(message.error) : undefined)
          else options.onEvent(event)
        } else if (message.type === "generation" && this.#pending) {
          const pending = this.#pending
          this.#pending = undefined
          pending.release()
          pending.resolve(message.value as Generation)
        } else if (message.type === "error") this.#end(new LiveFault(String(message.code)))
        else throw new Error("unexpected live message")
      } catch (error) { this.#end(error instanceof Error ? error : new Error("live protocol failed")) }
    }))
    wire.on("error", () => this.#end(new Error("live connection failed")))
    wire.on("close", () => this.#end(new Error("live connection closed")))
    if (options.signal?.aborted) this.close()
  }

  static async open(endpoint: string, key: string, model: string, options: LiveOptions): Promise<LiveSession> {
    options.signal?.throwIfAborted()
    const url = new URL(endpoint)
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) throw new Error("live inference requires HTTPS")
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    url.pathname = `${url.pathname.replace(/\/$/, "")}/live`
    const wire = new WebSocket(url, { headers: { authorization: `Bearer ${key}` }, handshakeTimeout: 15_000, maxPayload: 8 * 1024 * 1024, followRedirects: false })
    wire.on("error", () => {}) // Terminating an unfinished handshake emits an asynchronous error.
    return new Promise((resolve, reject) => {
      const fail = () => { cleanup(); wire.terminate(); reject(new Error("live inference could not connect")) }
      const timer = setTimeout(fail, 30_000)
      const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener("abort", fail); wire.removeListener("error", fail); wire.removeListener("close", fail); wire.removeListener("message", ready) }
      const ready = (data: WebSocket.RawData) => {
        try {
          const message = decodeLive(data.toString()) as Record<string, any>
          if (message.type === "error") throw new LiveFault(String(message.code))
          if (message.type !== "ready" || ![16000, 24000, 48000].includes(message.rate?.input) || ![16000, 24000, 48000].includes(message.rate?.output)) throw new Error("invalid live handshake")
          cleanup()
          resolve(new RemoteLiveSession(wire, message.rate, options))
        } catch (error) { cleanup(); wire.terminate(); reject(error) }
      }
      wire.once("message", ready)
      wire.once("error", fail)
      wire.once("close", fail)
      options.signal?.addEventListener("abort", fail, { once: true })
      wire.once("open", () => {
        try { wire.send(encodeLive({ type: "open", operation: randomUUID(), model, context: options.context, voice: options.voice, maxDurationMs: options.maxDurationMs })) }
        catch { fail() }
      })
    })
  }

  input(pcm: Uint8Array): void { if (!this.#ended) this.#send({ type: "audio", data: pcm }) }

  generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation> {
    if (this.#ended || this.#pending) return Promise.reject(new Error("live generation is unavailable"))
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const abort = () => this.#end(new Error("live generation cancelled"))
      const timer = setTimeout(() => this.#end(new Error("live generation timed out")), Math.min(options?.generationWallMs ?? 300_000, 300_000))
      const release = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort) }
      this.#pending = { resolve, reject, release }
      signal?.addEventListener("abort", abort, { once: true })
      try {
        this.#send({ type: "generate", context: { ...context, messages: context.messages.map(message => message.event && this.#occurrences.has(message.event)
          ? { ...message, event: this.#occurrences.get(message.event) } : message) }, options })
      } catch (error) { this.#end(error instanceof Error ? error : new Error("live generation failed")) }
    })
  }

  #send(value: unknown): void {
    if (this.#wire.readyState !== WebSocket.OPEN || this.#wire.bufferedAmount > 8 * 1024 * 1024) { this.#end(new Error("live transport capacity exceeded")); return }
    this.#wire.send(encodeLive(value))
  }
  #end(error?: Error): void {
    if (this.#ended) return
    this.#ended = true
    this.#options.signal?.removeEventListener("abort", this.#abort)
    this.#pending?.release()
    this.#pending?.reject(error ?? new Error("live session ended"))
    this.#pending = undefined
    this.#wire.terminate()
    this.#options.onEvent({ kind: "end", ...(error ? { error } : {}) })
  }
  close(): void { this.#end() }
}
