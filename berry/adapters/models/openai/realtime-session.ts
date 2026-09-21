import { OpenAIRealtimeWS } from "openai/realtime/ws"
import type { RealtimeClientEvent, RealtimeServerEvent, RealtimeResponseUsage } from "openai/resources/realtime/realtime"
import type { AddressFormat, Context, Generation, GenerationOptions, LiveEvent, LiveOptions, LiveSession, Modality, ModalityDefinition } from "../../../model.ts"
import { LiveFault } from "../../../model.ts"
import { realtimeContext, realtimeGeneration } from "./realtime-context.ts"
import { LiveIngress } from "../live-ingress.ts"

type Options = LiveOptions & Readonly<{
  key: string
  model: string
  endpoint?: string
  maxOutput: number
  maxRequestBytes: number
  timeoutMs: number
  addressFormat: AddressFormat
  modalities: ModalityDefinition
}>
type Pending = {
  turn: string
  id?: string
  interrupted: boolean
  bytes: number
  resolve: (value: Generation) => void
  reject: (error: Error) => void
  dispose: () => void
}
type AudioInput = { text?: string; address?: string; seen: boolean }
const MAX_BUFFER = 1_048_576
const MAX_OUTPUT = 8_388_608
const MAX_INPUTS = 2048
const positive = (value: number, name: string): number => {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new Error(`Invalid realtime ${name}`)
  return value
}
const tokenDetails = (details: { text_tokens?: number; audio_tokens?: number; image_tokens?: number } | undefined): Partial<Record<Modality, number>> => ({
  ...(details?.text_tokens === undefined ? {} : { text: details.text_tokens }),
  ...(details?.audio_tokens === undefined ? {} : { audio: details.audio_tokens }),
  ...(details?.image_tokens === undefined ? {} : { image: details.image_tokens }),
})

/** The SDK owns the wire protocol. This adapter owns one bounded connection,
 * never executes a tool, never schedules a frame and never retries a write. */
export class OpenAIRealtimeSession implements LiveSession {
  readonly rate = Object.freeze({ input: 24000, output: 24000 })
  readonly #options: Options
  readonly #wire: OpenAIRealtimeWS
  readonly #inputs = new Map<string, AudioInput>()
  readonly #queue: string[] = []
  readonly #ready: Promise<void>
  readonly #resolveReady: () => void
  readonly #rejectReady: (error: Error) => void
  readonly #lifetime: ReturnType<typeof setTimeout> | undefined
  readonly #dial: ReturnType<typeof setTimeout>
  readonly #abort: () => void
  #pending: Pending | undefined
  #ended: Error | undefined
  #configured = false
  #turn = 0

  private constructor(options: Options) {
    this.#options = options
    const duration = options.maxDurationMs === undefined ? undefined : positive(options.maxDurationMs, "duration")
    positive(options.timeoutMs, "timeout")
    positive(options.maxRequestBytes, "request bound")
    positive(options.maxOutput, "output tokens")
    options.signal?.throwIfAborted()
    let resolveReady!: () => void
    let rejectReady!: (error: Error) => void
    this.#ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
    this.#resolveReady = resolveReady
    this.#rejectReady = rejectReady
    this.#wire = new OpenAIRealtimeWS({ model: options.model, options: { maxPayload: MAX_BUFFER, handshakeTimeout: Math.min(options.timeoutMs, 20_000) } },
      { apiKey: options.key, baseURL: options.endpoint ?? "https://api.openai.com/v1" })
    if (duration !== undefined) this.#lifetime = setTimeout(() => this.#end(new Error("Realtime session duration exhausted")), duration)
    this.#dial = setTimeout(() => this.#end(new Error("Realtime session setup timed out")), Math.min(options.timeoutMs, 20_000))
    this.#abort = () => this.#end(new Error("Realtime session cancelled", { cause: options.signal?.reason }))
    options.signal?.addEventListener("abort", this.#abort, { once: true })
    this.#wire.on("error", error => this.#end(error))
    this.#wire.socket.on("close", () => this.#end(new Error("Realtime connection closed")))
    this.#wire.socket.on("open", () => {
      try {
        this.#send({ type: "session.update", session: {
          type: "realtime", output_modalities: ["audio"], tools: [], tool_choice: "none", truncation: "disabled",
          audio: {
            input: { format: { type: "audio/pcm", rate: 24000 }, transcription: { model: "gpt-4o-mini-transcribe" },
              turn_detection: { type: "server_vad", create_response: false, interrupt_response: false } },
            output: { format: { type: "audio/pcm", rate: 24000 }, voice: options.voice ?? "marin" },
          },
        } })
      } catch (error) { this.#end(error) }
    })
    const ingress = new LiveIngress(error => this.#end(error))
    this.#wire.on("event", event => {
      if (this.#ended) return
      ingress.push(Buffer.byteLength(JSON.stringify(event)), async () => { if (!this.#ended) await this.#receive(event) })
    })
  }

  static async open(options: Options): Promise<OpenAIRealtimeSession> {
    const session = new OpenAIRealtimeSession(options)
    await session.#ready
    return session
  }

  input(pcm16: Uint8Array): void {
    this.#assertReady()
    if (!pcm16.byteLength || pcm16.byteLength % 2 || pcm16.byteLength > 48_000) throw new Error("Realtime input must be at most one second of mono PCM16")
    this.#send({ type: "input_audio_buffer.append", audio: Buffer.from(pcm16).toString("base64") })
  }

  async generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation> {
    this.#assertReady()
    signal?.throwIfAborted()
    if (this.#pending) throw new Error("Realtime session already has an admitted response")
    const wall = positive(Math.min(options?.generationWallMs ?? this.#options.timeoutMs, this.#options.timeoutMs), "response wall")
    const audio = new Map<string, string>()
    const visible = new Set(context.messages.map(message => message.event ?? message.address))
    for (const [id, input] of this.#inputs) {
      if (input.address === undefined) continue
      if (visible.has(input.address)) {
        input.seen = true
        audio.set(input.address, id)
      } else if (input.seen) {
        this.#send({ type: "conversation.item.delete", item_id: id })
        this.#inputs.delete(id)
      }
    }
    const response = realtimeContext(context, audio, this.#options.addressFormat, this.#options.modalities)
    const turn = String(++this.#turn)
    const event: RealtimeClientEvent = { type: "response.create", response: { ...response, max_output_tokens: this.#options.maxOutput, metadata: { berry_turn: turn } } }
    if (Buffer.byteLength(JSON.stringify(event)) > this.#options.maxRequestBytes) throw new LiveFault("model_request_too_large")
    return new Promise<Generation>((resolve, reject) => {
      const timer = setTimeout(() => this.#end(new Error("Realtime response timed out")), wall)
      const abort = () => this.#end(new Error("Realtime generation cancelled", { cause: signal?.reason }))
      signal?.addEventListener("abort", abort, { once: true })
      this.#pending = { turn, interrupted: false, bytes: 0, resolve, reject,
        dispose: () => { clearTimeout(timer); signal?.removeEventListener("abort", abort) } }
      try { this.#send(event) } catch (error) { this.#end(error) }
    })
  }

  close(): void { this.#end() }

  async #receive(event: RealtimeServerEvent): Promise<void> {
    switch (event.type) {
      case "session.updated":
        this.#configured = true
        clearTimeout(this.#dial)
        this.#resolveReady()
        break
      case "input_audio_buffer.committed":
        if (this.#inputs.has(event.item_id)) break
        if (this.#inputs.size >= MAX_INPUTS || this.#queue.length >= 64) throw new Error("Realtime pending speech bound exceeded")
        this.#inputs.set(event.item_id, { seen: false })
        this.#queue.push(event.item_id)
        break
      case "conversation.item.input_audio_transcription.completed": {
        const input = this.#inputs.get(event.item_id)
        if (!input || input.text !== undefined) break
        input.text = event.transcript
        if (event.usage?.type === "duration") this.#emit({ kind: "transcriptionUsage", id: event.item_id, seconds: event.usage.seconds })
        else if (event.usage?.type === "tokens") this.#emit({ kind: "usage", id: event.item_id, source: "transcription",
          total: { input: event.usage.input_tokens, output: event.usage.output_tokens },
          input: tokenDetails(event.usage.input_token_details), output: { text: event.usage.output_tokens }, cached: {} })
        // Transcription completion may arrive out of order; ingress follows the
        // provider's audio commit order, not network timing of the ASR jobs.
        while (this.#queue.length && !this.#ended) {
          const id = this.#queue[0]!
          const held = this.#inputs.get(id)!
          if (held.text === undefined) break
          this.#queue.shift()
          // A transcript the record refuses is dropped, never a hangup; the provider keeps what was said.
          try { held.address = await this.#options.onInput(held.text) } catch { this.#inputs.delete(id); continue }
          if (this.#ended) return
          if (!held.address || [...this.#inputs.values()].some(other => other !== held && other.address === held.address)) throw new Error("Speech ingress must return a unique input-event address")
        }
        break
      }
      case "conversation.item.input_audio_transcription.failed": throw new Error("Realtime input transcription failed")
      case "input_audio_buffer.speech_started": {
        const pending = this.#pending
        if (pending && !pending.interrupted) {
          pending.interrupted = true
          if (pending.id) this.#send({ type: "response.cancel", response_id: pending.id })
        }
        this.#emit({ kind: "cut" })
        break
      }
      case "response.created": {
        const pending = this.#pending
        if (!pending || pending.id || event.response.metadata?.berry_turn !== pending.turn || !event.response.id) throw new Error("Unadmitted realtime response")
        pending.id = event.response.id
        if (pending.interrupted) this.#send({ type: "response.cancel", response_id: pending.id })
        break
      }
      case "response.output_audio.delta": {
        const pending = this.#response(event.response_id)
        if (pending.interrupted) break
        const data = Buffer.from(event.delta, "base64")
        pending.bytes += data.byteLength
        if (pending.bytes > MAX_OUTPUT || data.byteLength % 2) throw new Error("Invalid or excessive realtime audio output")
        this.#emit({ kind: "audio", item: event.item_id, data })
        break
      }
      case "response.output_text.delta":
      case "response.output_audio_transcript.delta":
      case "response.function_call_arguments.delta": {
        const pending = this.#response(event.response_id)
        pending.bytes += Buffer.byteLength(event.delta)
        if (pending.bytes > MAX_OUTPUT) throw new Error("Realtime output byte bound exceeded")
        break
      }
      case "response.done": {
        const pending = this.#response(event.response.id)
        this.#usage(pending.id!, event.response.usage)
        const generation = realtimeGeneration(event.response, pending.interrupted)
        if (this.#ended) break
        this.#pending = undefined
        pending.dispose()
        pending.resolve(generation)
        break
      }
    }
  }

  #usage(id: string, usage: RealtimeResponseUsage | undefined): void {
    if (usage?.input_tokens === undefined || usage.output_tokens === undefined) return
    const cached = usage.input_token_details?.cached_tokens
    this.#emit({ kind: "usage", id, source: "response",
      total: { input: usage.input_tokens, output: usage.output_tokens, ...(cached === undefined ? {} : { cached }) },
      input: tokenDetails(usage.input_token_details), output: tokenDetails(usage.output_token_details),
      cached: tokenDetails(usage.input_token_details?.cached_tokens_details) })
  }

  #response(id: string | undefined): Pending {
    if (!id || !this.#pending || this.#pending.id !== id) throw new Error("Realtime event has no matching admitted response")
    return this.#pending
  }

  #assertReady(): void {
    if (this.#ended) throw this.#ended
    if (!this.#configured) throw new Error("Realtime session is not ready")
  }

  #send(event: RealtimeClientEvent): void {
    if (this.#ended) throw this.#ended
    if (this.#wire.socket.readyState !== this.#wire.socket.OPEN) throw new Error("Realtime socket is not open")
    if (this.#wire.socket.bufferedAmount + Buffer.byteLength(JSON.stringify(event)) > Math.max(MAX_BUFFER, this.#options.maxRequestBytes)) {
      const error = new Error("Realtime transport queue exceeded")
      this.#end(error)
      throw error
    }
    this.#wire.send(event)
    if (this.#ended) throw this.#ended
  }

  #emit(event: LiveEvent): void { if (!this.#ended) this.#options.onEvent(event) }

  #end(cause?: unknown): void {
    if (this.#ended) return
    const error = cause instanceof Error ? cause : new Error(cause === undefined ? "Realtime session closed" : String(cause))
    this.#ended = error
    clearTimeout(this.#lifetime)
    clearTimeout(this.#dial)
    this.#options.signal?.removeEventListener("abort", this.#abort)
    this.#rejectReady(error)
    const pending = this.#pending
    this.#pending = undefined
    pending?.dispose()
    pending?.reject(error)
    this.#inputs.clear()
    this.#queue.length = 0
    // Termination is bounded even when the peer cannot complete a close handshake.
    this.#wire.socket.terminate()
    try { this.#options.onEvent({ kind: "end", ...(cause === undefined ? {} : { error }) }) }
    catch { /* A failing terminal observer must not prevent resource release. */ }
  }
}
