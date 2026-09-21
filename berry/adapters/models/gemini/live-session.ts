import { randomUUID } from "node:crypto"
import type { LiveServerMessage, ModalityTokenCount, UsageMetadata } from "@google/genai"
import type { AddressFormat, Context, Generation, GenerationItem, GenerationOptions, LiveEvent, LiveOptions, LiveSession, Modality, Usage, ModalityDefinition } from "../../../model.ts"
import { LiveFault } from "../../../model.ts"
import { jsonText, type Json } from "../../../utils/json.ts"
import { GeminiLiveTransport } from "./live-transport.ts"
import { GeminiLiveContext, liveContinuation, type NativeCall } from "./live-context.ts"
import { GeminiLiveInput } from "./live-input.ts"
import { LiveIngress } from "../live-ingress.ts"

type Options = LiveOptions & Readonly<{ key: string; model: string; endpoint?: string; maxOutput: number; maxRequestBytes: number; timeoutMs: number; addressFormat: AddressFormat; modalities: ModalityDefinition }>
type Pending = { resolve: (generation: Generation) => void; reject: (error: Error) => void }
type Recovery = { since: number; attempt: number; timer: ReturnType<typeof setTimeout> | undefined; error: Error }
const MAX_OUTPUT = 8_388_608
/** A hearing still going on is recorded in passages: at a sentence's end once it is this long, and at the bound whatever it ends with. */
const PASSAGE_CHARS = 400
const PASSAGE_BOUND = 1200
const passageDue = (heard: string): boolean => heard.length >= PASSAGE_BOUND || (heard.length >= PASSAGE_CHARS && /[.!?…]["')\]]?\s*$/.test(heard))
/** A caption carries the end of what is not yet on the record; a client's line holds no more. */
const CAPTION_CHARS = 4000
/** A close the provider chose for this session's own request (protocol, policy, size, private 4xxx codes) cannot
 * be answered by reconnecting; every other loss (network, going away, internal error) is retried. */
const FINAL_FAULT = /^gemini_ws_(1002|1003|1007|1008|1009|1010|4\d{3})$/
const isFinal = (error: Error): boolean => error instanceof LiveFault && FINAL_FAULT.test(error.code)
const details = (rows: ModalityTokenCount[] | undefined): Partial<Record<Modality, number>> => {
  const result: Partial<Record<Modality, number>> = {}
  for (const row of rows ?? []) {
    const name = row.modality?.toLowerCase()
    if (name && ["text", "image", "audio", "video"].includes(name) && row.tokenCount !== undefined) result[name as Modality] = row.tokenCount
  }
  return result
}
const bound = (value: number, name: string): number => {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new Error(`Invalid Gemini live ${name}`)
  return value
}

/** Gemini's automatic speech turns are projected into the same Model contract.
 * SDK callbacks can stream sound and persist input; only Processor executes the
 * resulting calls. No quiet timer guesses that a transcript or call is done.
 * The session ends only when its owner closes it or the provider finally refuses
 * it: a stalled response, a cancelled generation, a lost connection or audio
 * arriving faster than realtime fail that turn or drop those bytes, and the
 * session reconnects from the machine's record within its recovery window. */
export class GeminiLiveSession implements LiveSession {
  readonly rate = Object.freeze({ input: 16000, output: 24000 })
  readonly #options: Options
  readonly #context: GeminiLiveContext
  readonly #lifecycle = new AbortController()
  readonly #lifetime: ReturnType<typeof setTimeout> | undefined
  readonly #abort: () => void
  readonly #heard = new Set<string>()
  readonly #cancelled = new Set<string>()
  #wire: GeminiLiveTransport | undefined
  #input: GeminiLiveInput | undefined
  #responseActivity: (() => void) | undefined
  #awaitingCalls: readonly NativeCall[] = []
  #epoch = ""
  #ended: Error | undefined
  #pending: Pending | undefined
  #queued: Generation | undefined
  #generating = false
  #automatic = false
  readonly #captioned = { heard: "", said: "" }
  #dirty = false
  #interrupted = false
  #inputText = ""
  #outputText = ""
  #bytes = 0
  #usage: Usage | undefined
  #usageEvent: Extract<LiveEvent, { kind: "usage" }> | undefined
  #usageTurn = 0
  #turn = 0
  #backlog: Uint8Array[] = []
  #backlogBytes = 0
  #audioAt = performance.now()
  #audioAllowance = 64_000
  #playoutUntil = 0
  #lastContext: Context | undefined
  #connecting: Promise<void> | undefined
  #recovery: Recovery | undefined
  #dropped = 0

  private constructor(options: Options) {
    this.#options = options
    bound(options.maxRequestBytes, "request bound")
    bound(options.timeoutMs, "timeout")
    bound(options.maxOutput, "output limit")
    options.signal?.throwIfAborted()
    this.#context = new GeminiLiveContext(options.addressFormat, options.modalities)
    if (options.maxDurationMs !== undefined) this.#lifetime = setTimeout(() => this.#end(new Error("Gemini live session duration exhausted")), bound(options.maxDurationMs, "duration"))
    this.#abort = () => this.#end(new Error("Gemini live session cancelled", { cause: options.signal?.reason }))
    options.signal?.addEventListener("abort", this.#abort, { once: true })
  }

  static async open(options: Options): Promise<GeminiLiveSession> {
    const session = new GeminiLiveSession(options)
    try { await session.#connect(options.context); return session }
    catch (error) { session.#end(error); throw error }
  }

  input(pcm16: Uint8Array): void {
    this.#assertOpen()
    if (!pcm16.byteLength || pcm16.byteLength % 2 || pcm16.byteLength > 32_000) throw new Error("Gemini input must be at most one second of mono PCM16")
    const now = performance.now()
    this.#audioAllowance = Math.min(64_000, this.#audioAllowance + (now - this.#audioAt) * 32) - pcm16.byteLength
    this.#audioAt = now
    // Sound faster than realtime is a burst after a hiccup, not a reason to hang up: the excess is dropped.
    if (this.#audioAllowance < 0) { this.#audioAllowance = 0; this.#dropped += pcm16.byteLength; return }
    if (this.#wire) this.#wire.input({ audio: { mimeType: "audio/pcm;rate=16000", data: Buffer.from(pcm16).toString("base64") } })
    else {
      this.#backlogBytes += pcm16.byteLength
      this.#backlog.push(pcm16.slice())
      // A reconnect queue keeps the newest second of speech; older sound is dropped, never the session.
      while (this.#backlogBytes > 64_000) { const oldest = this.#backlog.shift()!; this.#backlogBytes -= oldest.byteLength; this.#dropped += oldest.byteLength }
    }
  }

  /** Bytes of microphone sound dropped for arriving faster than realtime or while reconnecting. */
  get dropped(): number { return this.#dropped }

  async generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation> {
    this.#assertOpen()
    signal?.throwIfAborted()
    if (this.#generating) throw new Error("Gemini live session already has an admitted response")
    // A reviewed code, final for this context: the remote road ends the call with it instead of redialing every
    // second with the same context for a minute (a call's line of 36 messages, phone 2026-09-21).
    if (Buffer.byteLength(JSON.stringify(context)) > this.#options.maxRequestBytes) throw new LiveFault("model_request_too_large")
    const wallMs = options?.generationWallMs === undefined ? undefined : bound(options.generationWallMs, "response wall")
    this.#generating = true
    this.#lastContext = context
    // Spoken output can last longer than a request timeout. Substantive native
    // output renews the idle bound; an explicit caller wall still bounds the
    // whole response. Usage/heartbeat traffic is not progress. A stall or a
    // wall fails this response and reconnects; it does not end the session.
    let timer: ReturnType<typeof setTimeout>
    this.#responseActivity = () => {
      clearTimeout(timer)
      // Gemini may generate PCM faster than playback and defer turnComplete
      // until it has played. These observed bytes grant only their exact duration.
      const remaining = Math.max(0, this.#playoutUntil - performance.now())
      timer = setTimeout(() => this.#recover(new Error("Gemini live response stalled")), this.#options.timeoutMs + remaining)
    }
    this.#responseActivity()
    const wall = wallMs === undefined ? undefined
      : setTimeout(() => this.#recover(new Error("Gemini live response exceeded its caller wall")), wallMs)
    const abort = () => this.#recover(new Error("Gemini live generation cancelled", { cause: signal?.reason }))
    signal?.addEventListener("abort", abort, { once: true })
    try {
      if (this.#wire === undefined) await this.#reconnect(context)
      this.#assertOpen()
      const config = this.#context.configuration(context, this.#options.voice ?? "Aoede", this.#options.maxOutput, this.#options.languages ?? [])
      const reconfigured = this.#context.reconfigured(config)
      if (reconfigured || (!this.#queued && !this.#context.contains(context, this.#epoch, this.#awaitingCalls))) {
        this.#cut(reconfigured ? "reconfigured" : "context_diverged")
        this.#queued = undefined
        await this.#connect(context, reconfigured ? "reconfigured" : "context_diverged")
      } else if (this.#context.moved(context)) this.#context.resync(context)
      this.#assertOpen()
      const tail = this.#context.tail(context, this.#epoch, this.#heard)
      if (this.#queued) {
        // A provider turn already answered native microphone input. New machine
        // work must be delivered on the next admission, not lost behind it.
        if (tail.turns.length || tail.responses.length) {
          this.#context.reset(config)
          this.#cut("machine_work_behind_provider_turn")
          this.#queued = undefined
          await this.#connect(context, "machine_work_behind_provider_turn")
          return await this.#request(context)
        }
        const result = this.#queued
        this.#queued = undefined
        return result
      }
      return await this.#dispatch(tail)
    } catch (error) {
      if (!this.#ended && this.#wire !== undefined) this.#recover(error instanceof Error ? error : new Error(String(error)))
      throw error
    } finally {
      this.#generating = false
      this.#responseActivity = undefined
      clearTimeout(timer!)
      clearTimeout(wall)
      signal?.removeEventListener("abort", abort)
    }
  }

  close(): void { this.#end() }

  async #request(context: Context): Promise<Generation> { return this.#dispatch(this.#context.tail(context, this.#epoch, this.#heard)) }

  #dispatch(tail: ReturnType<GeminiLiveContext["tail"]>): Promise<Generation> {
    const responses = tail.responses.filter(response => response.id === undefined || !this.#cancelled.has(response.id))
    const writes = tail.turns.length > 0 || responses.length > 0 || this.#input?.pending === true
    if (!writes && !this.#automatic && !this.#dirty) return Promise.resolve({ items: [], finishReason: "yield" })
    return new Promise<Generation>((resolve, reject) => {
      this.#pending = { resolve, reject }
      this.#trace("dispatch", { turns: tail.turns.length, responses: responses.length, automatic: this.#automatic, dirty: this.#dirty })
      try {
        this.#input!.write(tail.turns, responses)
        if (responses.length) this.#awaitingCalls = []
      } catch (error) { this.#end(error) }
    })
  }

  /** One reconnection at a time; a failed attempt schedules the next within the recovery window. */
  #reconnect(context: Context): Promise<void> {
    return this.#connecting ??= this.#connect(context).then(() => {
      if (this.#recovery) { clearTimeout(this.#recovery.timer); this.#recovery = undefined }
    }, error => { this.#recover(error instanceof Error ? error : new Error(String(error))); throw error })
      .finally(() => { this.#connecting = undefined })
  }

  /** The turn fails, the sound is cut, and the session comes back from the machine's record. */
  #recover(error: Error): void {
    if (this.#ended) return
    if (isFinal(error)) { this.#end(error); return }
    this.#wire?.close()
    this.#wire = undefined
    this.#input = undefined
    try { this.#flushUsage() } catch { /* Observer failure cannot keep a dead wire. */ }
    this.#playoutUntil = 0
    this.#awaitingCalls = []
    this.#clearTurn()
    const pending = this.#pending
    this.#pending = undefined
    this.#queued = undefined
    this.#cut(`recover: ${error.message.slice(0, 160)}`)
    pending?.reject(error)
    if (this.#recovery === undefined) this.#recovery = { since: performance.now(), attempt: 0, timer: undefined, error }
    else this.#recovery.error = error
    this.#schedule()
  }

  #schedule(): void {
    const recovery = this.#recovery
    if (recovery === undefined || recovery.timer !== undefined || this.#ended) return
    if (performance.now() - recovery.since > this.#recoveryMs()) { this.#end(recovery.error); return }
    recovery.timer = setTimeout(() => {
      recovery.timer = undefined
      if (this.#ended || this.#wire !== undefined || this.#lastContext === undefined) return
      recovery.attempt++
      void this.#reconnect(this.#lastContext).catch(() => undefined)
    }, Math.min(5000, 250 * 2 ** recovery.attempt))
    recovery.timer.unref()
  }

  /** How long a lost provider connection is retried before the session ends: well past one setup timeout. */
  #recoveryMs(): number { return Math.max(10_000, this.#options.timeoutMs * 4) }

  async #connect(context: Context, reason = "open"): Promise<void> {
    this.#trace("connect", { reason, messages: context.messages.length, languages: [...(this.#options.languages ?? [])] })
    this.#flushUsage()
    this.#lastContext = context
    const epoch = randomUUID()
    this.#epoch = epoch
    this.#usageEvent = undefined
    this.#usageTurn = 0
    this.#wire?.close()
    this.#wire = undefined
    this.#heard.clear()
    this.#cancelled.clear()
    this.#automatic = false
    this.#awaitingCalls = []
    this.#playoutUntil = 0
    this.#clearTurn()
    const config = this.#context.configuration(context, this.#options.voice ?? "Aoede", this.#options.maxOutput, this.#options.languages ?? [])
    this.#context.reset(config)
    const ingress = new LiveIngress(error => { if (this.#epoch === epoch) this.#recover(error) })
    this.#wire = await GeminiLiveTransport.open({ key: this.#options.key, model: this.#options.model, config,
      ...(this.#options.endpoint === undefined ? {} : { endpoint: this.#options.endpoint }),
      timeoutMs: Math.min(this.#options.timeoutMs, 20_000), signal: this.#lifecycle.signal,
      event: event => { ingress.push(Buffer.byteLength(JSON.stringify(event)), async () => {
        if (this.#epoch === epoch && !this.#ended) await this.#receive(event)
      }) },
      fault: error => { if (this.#epoch === epoch) this.#recover(error) },
    })
    if (this.#ended) { this.#wire.close(); throw this.#ended }
    // The empty invocation's unaddressed execution directive is setup history,
    // not a spoken request. Do not manufacture an automatic greeting/tool call.
    const setupOnly = context.argument !== undefined && context.messages.every(message =>
      message.role === "user" && ("observation" in message && message.observation === true || !message.address && !message.event))
    this.#input = new GeminiLiveInput(this.#wire, this.#context.tail(context, epoch, this.#heard).turns, !setupOnly)
    for (const pcm16 of this.#backlog) this.#wire.input({ audio: { mimeType: "audio/pcm;rate=16000", data: Buffer.from(pcm16).toString("base64") } })
    this.#backlog = []
    this.#backlogBytes = 0
  }

  async #receive(event: LiveServerMessage): Promise<void> {
    try { await this.#received(event) } finally { this.#caption() }
  }

  /** The words heard and said that the record does not hold yet, as the provider gives them: a client shows them at
   * once, and the record's own rows take their place (desktop 2026-09-19: the person's words stood in the feed only
   * once the answer was generated, and the answer's only once it was spoken to its end). */
  #caption(): void {
    if (this.#ended) return
    const heard = this.#inputText.slice(-CAPTION_CHARS), said = this.#interrupted ? "" : this.#outputText.slice(-CAPTION_CHARS)
    if (heard !== this.#captioned.heard) { this.#captioned.heard = heard; this.#emit({ kind: "caption", side: "heard", text: heard }) }
    if (said !== this.#captioned.said) { this.#captioned.said = said; this.#emit({ kind: "caption", side: "said", text: said }) }
  }

  async #received(event: LiveServerMessage): Promise<void> {
    if (event.toolCall?.functionCalls?.length || event.serverContent?.outputTranscription?.text
      || event.serverContent?.modelTurn?.parts?.some(part => part.inlineData?.data || part.text && !part.thought)) this.#responseActivity?.()
    if (Buffer.byteLength(JSON.stringify(event)) > MAX_OUTPUT) throw new Error("Gemini live event byte bound exceeded")
    if (event.usageMetadata) this.#count(event.usageMetadata)
    for (const id of event.toolCallCancellation?.ids ?? []) {
      if (this.#cancelled.size >= 2048) throw new Error("Gemini cancelled call bound exceeded")
      this.#cancelled.add(id)
    }
    const content = event.serverContent
    if (event.goAway) this.#trace("go_away", { timeLeft: String(event.goAway.timeLeft ?? "") })
    if (event.toolCall?.functionCalls?.length) this.#trace("tool_call", { calls: event.toolCall.functionCalls.map(call => String(call.name ?? "?")), saidChars: this.#outputText.length })
    if (event.toolCallCancellation?.ids?.length) this.#trace("tool_call_cancelled", { ids: event.toolCallCancellation.ids.length })
    if (content?.generationComplete) this.#trace("generation_complete", { saidChars: this.#outputText.length, audioMs: Math.round(this.#bytes / 48) })
    if (content?.turnComplete) {
      // The provider's own word for why the turn ended stands in the log: a turn that stops mid-sentence is read
      // from it, with how much was said and how much sound was still to play.
      this.#trace("turn_complete", { reason: String(content.turnCompleteReason ?? ""), waitingForInput: content.waitingForInput === true, saidChars: this.#outputText.length,
        audioMs: Math.round(this.#bytes / 48), playoutLeftMs: Math.max(0, Math.round(this.#playoutUntil - performance.now())), interrupted: this.#interrupted, pending: this.#pending !== undefined,
        ...(this.#usage === undefined ? {} : { outputTokens: this.#usage.output, inputTokens: this.#usage.input, cap: this.#options.maxOutput,
          // The provider ends a turn at its cap mid-word and names no reason: the count says it.
          capped: this.#usage.output >= this.#options.maxOutput * 0.8 }) })
      this.#playoutUntil = 0
      // A tool batch settles a Processor generation before the provider turn
      // ends. Only the native boundary closes its financial usage snapshot.
      this.#flushUsage()
      this.#usageTurn++
      if (this.#ended) return
    }
    if (content?.interrupted) {
      const playoutLeft = this.#playoutUntil - performance.now()
      this.#playoutUntil = 0
      this.#responseActivity?.()
      // The cut belongs to the turn that was speaking: the one in progress when it has produced output, or produces
      // it in this very message; otherwise the previous answer's playout, which the turn now pending must not
      // inherit (desktop 2026-09-18: an owner's interruption of the last answer left the next turn empty).
      const speaking = this.#dirty || Boolean(content.modelTurn?.parts?.length || content.outputTranscription?.text || event.toolCall?.functionCalls?.length)
      if (speaking) this.#interrupted = true
      // The words the voice had begun stand in the trace: the record keeps nothing of a turn that was cut, and a call
      // where the voice kept starting and stopping is read from what it was starting to say.
      this.#cut("provider_interrupted", { speaking, saidChars: this.#outputText.length, said: this.#outputText.slice(0, 240), audioMs: Math.round(this.#bytes / 48), playoutLeftMs: Math.max(0, Math.round(playoutLeft)) })
    }
    if (content?.inputTranscription?.text) {
      // A hearing without a pause, a stream playing or people talking on, is one provider activity for minutes: what
      // is heard is recorded in passages, at a sentence's end or at the bound, so the record, the feed and the silence
      // a classifier measures are current (desktop 2026-09-19: 3 min 42 s of a cast reached the record as one input of
      // 3.9 kB after the video was paused, and the line had looked silent all the while). A passage is recorded only
      // when more words have come, the evidence that the hearing goes on, so the hearing's end always holds words
      // of its own and wakes the line.
      if (content.inputTranscription.text.trim() && passageDue(this.#inputText)) await this.#flushInput(true)
      this.#inputText += content.inputTranscription.text
      if (this.#inputText.length > this.#options.maxRequestBytes) throw new Error("Gemini transcription bound exceeded")
    }
    if (content?.inputTranscription?.finished) await this.#flushInput()
    if (content?.generationComplete) await this.#flushInput()
    if (content?.outputTranscription?.text && !this.#interrupted) {
      this.#outputText += content.outputTranscription.text
      this.#bytes += Buffer.byteLength(content.outputTranscription.text)
      this.#dirty = true
    }
    for (const part of content?.modelTurn?.parts ?? []) {
      if (part.thought) continue
      if (part.inlineData) {
        if (part.inlineData.mimeType !== "audio/pcm;rate=24000" || !part.inlineData.data) throw new Error("Unsupported Gemini live audio format")
        const data = Buffer.from(part.inlineData.data, "base64")
        this.#bytes += data.byteLength
        this.#dirty = true
        if (data.byteLength % 2) throw new Error("Invalid Gemini PCM16 output")
        if (!this.#interrupted) {
          if (!content?.turnComplete) this.#playoutUntil = Math.max(performance.now(), this.#playoutUntil) + data.byteLength / 48
          this.#responseActivity?.()
          this.#emit({ kind: "audio", item: `${this.#epoch}:${this.#turn}`, data })
        }
      }
      // Spoken text has one witness: outputTranscription. Text parts can be
      // provider reasoning or duplicate transcripts and are not a second voice.
    }
    if (this.#bytes > MAX_OUTPUT) throw new Error("Gemini live output byte bound exceeded")
    if (event.toolCall?.functionCalls?.length) {
      await this.#flushInput()
      const items: GenerationItem[] = this.#outputText ? [{ kind: "text", text: this.#outputText }] : []
      const native: NativeCall[] = []
      for (const call of event.toolCall.functionCalls) {
        if (this.#interrupted || (call.id !== undefined && this.#cancelled.has(call.id))) continue
        if (!call.name || !call.id || native.some(held => held.id === call.id)) throw new Error("Invalid Gemini function call identity")
        const args = this.#context.arguments(call.name, (call.args ?? {}) as Json)
        jsonText(args as Json)
        items.push({ kind: "call", tool: call.name, arguments: args as Json })
        native.push({ name: call.name, id: call.id, args: (call.args ?? {}) as Record<string, Json> })
      }
      this.#settle(items, native)
    } else if (content?.turnComplete && (this.#pending || this.#dirty || this.#interrupted || this.#automatic || this.#inputText)) {
      // A completed silent response is still a completed response. Waiting for
      // an audio chunk after turnComplete turns provider silence into a timeout.
      await this.#flushInput()
      this.#settle(this.#outputText ? [{ kind: "text", text: this.#outputText }] : [], [])
    }
  }

  async #flushInput(passage = false): Promise<void> {
    if (!this.#inputText.trim()) { this.#inputText = ""; return }
    const text = this.#inputText
    this.#inputText = ""
    // Words the record refuses (a barrier, a closing call) are dropped, never a hangup: the provider keeps its own
    // context of what was said and the session keeps listening.
    let address: string
    this.#trace("heard", { chars: text.length, passage })
    try { address = await this.#options.onInput(text, passage ? { passage: true } : undefined) } catch { this.#dropped += 1; this.#trace("heard_dropped", { chars: text.length }); return }
    if (this.#ended) throw this.#ended
    if (!address || this.#heard.has(address)) throw new Error("Gemini speech ingress must return a unique input-event address")
    if (this.#heard.size >= 2048) throw new Error("Gemini speech context bound exceeded")
    this.#heard.add(address)
    // The provider's turn belongs to the hearing's end: a passage promises no response of its own.
    if (!passage) this.#automatic = true
  }

  #settle(items: readonly GenerationItem[], native: readonly NativeCall[]): void {
    this.#awaitingCalls = native
    const generation: Generation = { items: this.#interrupted ? [] : items, finishReason: !this.#interrupted && native.length ? "tool" : "yield",
      continuation: liveContinuation(this.#epoch, this.#interrupted ? [] : native), ...(this.#usage === undefined ? {} : { usage: this.#usage }) }
    const pending = this.#pending
    this.#pending = undefined
    if (pending) pending.resolve(generation)
    else {
      if (this.#queued) throw new Error("Gemini unconsumed response bound exceeded")
      this.#queued = generation
    }
    this.#automatic = false
    this.#clearTurn()
    this.#turn++
  }

  #clearTurn(): void {
    this.#dirty = false
    this.#interrupted = false
    this.#inputText = ""
    this.#outputText = ""
    this.#bytes = 0
    this.#usage = undefined
  }

  #count(usage: UsageMetadata): void {
    if (usage.promptTokenCount === undefined || usage.responseTokenCount === undefined) return
    // Native Live counts response candidates separately from hidden text thoughts.
    // Normalized output includes both, even when a short spoken answer is smaller
    // than its reasoning. responseTokensDetails describes only the candidates.
    const output = details(usage.responseTokensDetails)
    if (usage.thoughtsTokenCount) output.text = (output.text ?? 0) + usage.thoughtsTokenCount
    this.#usage = { input: usage.promptTokenCount, output: usage.responseTokenCount + (usage.thoughtsTokenCount ?? 0),
      ...(usage.cachedContentTokenCount === undefined ? {} : { cached: usage.cachedContentTokenCount }),
      ...(usage.thoughtsTokenCount === undefined ? {} : { reasoning: usage.thoughtsTokenCount }) }
    this.#usageEvent = { kind: "usage", id: `${this.#epoch}:${this.#usageTurn}`, source: "response", total: this.#usage, input: details(usage.promptTokensDetails), output, cached: details(usage.cacheTokensDetails) }
  }

  #assertOpen(): void { if (this.#ended) throw this.#ended }
  #flushUsage(): void {
    const event = this.#usageEvent
    this.#usageEvent = undefined
    if (event) this.#options.onEvent(event)
  }
  #emit(event: LiveEvent): void { if (!this.#ended) this.#options.onEvent(event) }
  /** For the log alone: an observer that fails never touches the session. */
  #trace(event: string, data: Readonly<Record<string, Json>> = {}): void { try { this.#emit({ kind: "trace", event, data: { turn: this.#turn, ...data } }) } catch { /* The log is no part of the call. */ } }
  /** The listener's sound is cut, and the log says why: the provider heard the person, the session was rebuilt, or it failed. */
  #cut(reason: string, data: Readonly<Record<string, Json>> = {}): void { this.#trace("cut", { reason, ...data }); this.#emit({ kind: "cut" }) }

  #end(cause?: unknown): void {
    if (this.#ended) return
    const error = cause instanceof Error ? cause : new Error(cause === undefined ? "Gemini live session closed" : String(cause))
    // Preserve the last actual metadata even when the native turn was interrupted.
    // This remains a partial observation, never a final session-cost assertion.
    this.#ended = error
    try { this.#flushUsage() } catch { /* Observer failure cannot retain the SDK resource. */ }
    clearTimeout(this.#lifetime)
    if (this.#recovery) { clearTimeout(this.#recovery.timer); this.#recovery = undefined }
    this.#options.signal?.removeEventListener("abort", this.#abort)
    this.#lifecycle.abort()
    this.#wire?.close()
    this.#wire = undefined
    this.#pending?.reject(error)
    this.#pending = undefined
    this.#queued = undefined
    this.#backlog = []
    this.#heard.clear()
    this.#cancelled.clear()
    try { this.#options.onEvent({ kind: "end", ...(cause === undefined ? {} : { error }) }) }
    catch { /* Cleanup remains terminal when a listener fails. */ }
  }
}
