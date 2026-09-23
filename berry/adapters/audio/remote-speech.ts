import { randomUUID } from "node:crypto"
import WebSocket from "ws"
import { parseJson } from "../../utils/parse-json.cjs"
import { LiveFault } from "../../model.ts"
import { SPEECH_RATE, type SpeechStream, type SpeechStreamOptions, type SpeechStreams, type SpeechUtterance } from "../../world/audio.ts"
import { ownerVoiceObservation } from "./remote.ts"

/** A reviewed refusal from the remote side; its code is the whole message, and it travels a media wire as one. */
export class SpeechFault extends LiveFault {}

/** Sound waiting on the wire beyond this is a stalled stream, not a slow one: about thirty seconds. */
const WIRE_CAPACITY = 1_048_576

const wireUrl = (endpoint: string): URL => {
  const url = new URL(endpoint)
  if (url.username || url.password || url.search || url.hash) throw new Error("invalid_speech_endpoint")
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) throw new Error("speech_stream_requires_https")
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  return url
}

/** One wire per stream, admitted by Cloud before the first sample flows. A lost wire ends the stream: the
 * sound between was never carried, and the owner decides whether to open another. */
export class RemoteSpeechStreams implements SpeechStreams {
  readonly #url: URL
  readonly #key: string
  constructor(endpoint: string, key: string) {
    this.#url = wireUrl(endpoint)
    this.#key = key
  }

  open(options: SpeechStreamOptions): Promise<SpeechStream> {
    options.signal?.throwIfAborted()
    const wire = new WebSocket(this.#url, { headers: { authorization: `Bearer ${this.#key}` }, handshakeTimeout: 15_000, maxPayload: 1_048_576, followRedirects: false })
    return new RemoteSpeechStream(wire, options).ready
  }
}

/** Every handler stands from the dial: a line the remote side sends right after ready is never lost. */
class RemoteSpeechStream implements SpeechStream {
  readonly ready: Promise<SpeechStream>
  readonly #wire: WebSocket
  readonly #options: SpeechStreamOptions
  readonly #abort: () => void
  #resolve!: (stream: SpeechStream) => void
  #reject!: (error: Error) => void
  #model: string | undefined
  #sequence = -1
  #heard = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  #ended = false

  constructor(wire: WebSocket, options: SpeechStreamOptions) {
    this.#wire = wire
    this.#options = options
    this.ready = new Promise((resolve, reject) => { this.#resolve = resolve; this.#reject = reject })
    this.#abort = () => this.#end(this.#model === undefined ? new SpeechFault("speech_unreachable") : new Error("speech stream aborted", { cause: options.signal?.reason }))
    // A Cloud that does not answer is a reviewed code the person can act on, not a private failure of the model.
    this.#timer = setTimeout(() => this.#end(new SpeechFault("speech_unreachable")), 30_000)
    // A Cloud that composes no stream says 404: not offered, so the machine stops asking; a refused credential says so too.
    wire.on("unexpected-response", (_request, response) => this.#end(new SpeechFault(response.statusCode === 404 ? "speech_not_offered"
      : response.statusCode === 401 || response.statusCode === 403 ? "speech_access_refused" : `speech_http_${response.statusCode ?? 0}`)))
    wire.on("error", () => this.#end(this.#model === undefined ? new SpeechFault("speech_unreachable") : new Error("speech connection failed")))
    wire.on("close", () => this.#end(this.#model === undefined ? new SpeechFault("speech_unreachable") : new Error("speech connection closed")))
    wire.on("open", () => {
      try { wire.send(JSON.stringify({ type: "open", operation: randomUUID(), owner: options.owner === true, ...(options.device === undefined ? {} : { device: options.device }),
        ...(options.maxDurationMs === undefined ? {} : { maxDurationMs: options.maxDurationMs }) })) }
      catch { this.#end(new SpeechFault("speech_unreachable")) }
    })
    wire.on("message", (data, binary) => {
      if (this.#ended) return
      try {
        if (binary) throw new Error("unexpected speech binary message")
        const message = parseJson(data.toString()) as Record<string, unknown>
        if (message.type === "error") { this.#end(new SpeechFault(String(message.code))); return }
        if (this.#model === undefined) {
          if (message.type !== "ready" || message.rate !== SPEECH_RATE || typeof message.model !== "string") throw new Error("invalid speech handshake")
          this.#model = message.model
          clearTimeout(this.#timer)
          this.#timer = undefined
          this.#resolve(this)
        } else if (message.type === "utterance") this.#options.onEvent({ kind: "utterance", utterance: this.#utterance(message) })
        else if (message.type === "dropped") {
          const span = this.#span(message)
          if (typeof message.reason !== "string" || !/^[a-z_]{1,64}$/.test(message.reason)) throw new Error("invalid speech drop")
          this.#options.onEvent({ kind: "dropped", ...span, reason: message.reason })
        } else if (message.type === "ended") this.#end()
        else throw new Error("unexpected speech message")
      } catch (error) { this.#end(error instanceof Error ? error : new Error("speech protocol failed")) }
    })
    options.signal?.addEventListener("abort", this.#abort, { once: true })
    if (options.signal?.aborted) this.#abort()
  }

  /** Spans are half-open sample ranges on the stream's clock, in sequence order and never overlapping. */
  #span(message: Record<string, unknown>): Readonly<{ sequence: number; start: number; end: number }> {
    const { sequence, start, end } = message
    if (sequence !== this.#sequence + 1 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || (start as number) < this.#heard || (end as number) <= (start as number)) throw new Error("invalid speech span")
    this.#sequence = sequence as number
    this.#heard = end as number
    return { sequence: sequence as number, start: start as number, end: end as number }
  }

  #utterance(message: Record<string, unknown>): SpeechUtterance {
    const span = this.#span(message)
    if (typeof message.text !== "string" || Buffer.byteLength(message.text) > 65_536 || message.model !== this.#model) throw new Error("invalid speech utterance")
    if (Object.keys(message).some(key => !["type", "sequence", "start", "end", "text", "model", "owner"].includes(key))) throw new Error("invalid speech utterance")
    return { ...span, text: message.text, model: this.#model!, ...(message.owner === undefined ? {} : { owner: ownerVoiceObservation(message.owner) }) }
  }

  input(pcm16: Uint8Array): void {
    if (this.#ended || this.#timer !== undefined) return // Sound after close is not carried; the flush is of what was heard.
    if (pcm16.byteLength % 2) throw new Error("speech input requires whole PCM16 samples")
    if (this.#wire.readyState !== WebSocket.OPEN || this.#wire.bufferedAmount > WIRE_CAPACITY) { this.#end(new SpeechFault("speech_transport_capacity_exceeded")); return }
    try { this.#wire.send(pcm16, { binary: true }) } catch (error) { this.#end(error instanceof Error ? error : new Error("speech send failed")) }
  }

  close(): void {
    if (this.#ended || this.#timer !== undefined) return
    if (this.#wire.readyState !== WebSocket.OPEN) { this.#end(); return }
    try { this.#wire.send(JSON.stringify({ type: "close" })) } catch { this.#end(); return }
    this.#timer = setTimeout(() => this.#end(new SpeechFault("speech_close_timeout")), 30_000)
    this.#timer.unref()
  }

  #end(error?: Error): void {
    if (this.#ended) return
    this.#ended = true
    clearTimeout(this.#timer)
    this.#options.signal?.removeEventListener("abort", this.#abort)
    this.#wire.terminate()
    if (this.#model === undefined) { this.#reject(error ?? new SpeechFault("speech_unreachable")); return }
    this.#options.onEvent({ kind: "end", ...(error ? { error } : {}) })
  }
}
