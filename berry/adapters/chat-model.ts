import OpenAI from "openai"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { ProcessorFault } from "../processor/fault.ts"
import type { Model, Listener, ModelRequest, ModelResponse } from "../model/model.ts"
import type { Protocol, ReasoningEffort } from "../model/catalog.ts"
import { Logger } from "../infra/log.ts"
import { carrierOf, foldStream, wireMessages, wireTools } from "./chat-wire.ts"


/**
 * The chat-dialect model: ONE adapter for every provider speaking the
 * chat-completions wire, carried by the `openai` library over each
 * provider's own REST command. What varies between providers is DATA, not
 * mechanism — the dialect table below is the whole difference, keyed by
 * the catalog's own protocol word. A vendor SDK once sat on the
 * openrouter row and its zod validation refused wire parts the REST
 * endpoint happily serves (a video_url part died 5 ms from home, never
 * reaching the network) — the machine speaks the wire, not a client
 * library's opinion of it.
 */

/** The overflow's vendor notations: each dialect words its window
 * refusal its own way; the signs map them all onto the ONE processor
 * exception whose terminal trap Processor commits. */
const OVERFLOW_SIGNS = /context[_ ](length|window)|maximum context|too many tokens|prompt is too long|input is too long|exceeds? .{0,24}context/i

/** THE SPEND SIGNS: a refusal for money, not for rate — a spend cap, an
 * exhausted quota or balance, a payment demand. Every provider words it
 * differently and most send it as the same 429 a rate limit wears; the
 * difference that matters is that no wait mends it. */
const SPEND_SIGNS = /spend[_ ]limit|usage[_ ]limit|insufficient[_ ](quota|credits?|balance|funds)|credit[_ ]balance|exceeded your current quota|quota exceeded|billing|payment required|budget/i

/** A provider's refusal for spend: 402 outright, or a 429/403 that names
 * money and carries no retry-after — the rate-limit answer always names
 * its wait. Retrying such a refusal only burns the remaining allowance. */
export const spendLimited = (error: unknown): boolean => {
  if (!(error instanceof OpenAI.APIError)) return false
  if (error.status === 402) return true
  if (error.status !== 429 && error.status !== 403) return false
  if (error.headers?.get("retry-after") !== null && error.headers?.get("retry-after") !== undefined) return false
  return SPEND_SIGNS.test(String(error.message ?? "")) || SPEND_SIGNS.test(JSON.stringify((error as { error?: unknown }).error ?? ""))
}

/** The dialect table: everything one protocol writes differently from
 * another — the default endpoint, this endpoint's own output-cap word, and
 * a router's routing word: the key under which a catalog entry's pinned
 * upstream hosts ride (`provider: { order, allow_fallbacks: false }` — the
 * hosts in order and no other; an endpoint that is its own host has no
 * such word). A provider's noise — a think wrapper leaked into content —
 * dies at the stream fold, the one reader of the raw text, for every row.
 * One row per catalog protocol; a second statement of any difference would
 * let the models drift. */
const DIALECTS: Readonly<{ [protocol in Protocol]: Readonly<{ baseUrl?: string; cap: string; routing?: string; caches?: boolean }> }> = {
  // this endpoint caps output with max_completion_tokens; a baseUrl models
  // any OpenAI-compatible server (vLLM, ollama) on the same row
  openai: { cap: "max_completion_tokens" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", cap: "max_tokens", routing: "provider", caches: true },
}

/** Prompt caching where the dialect honors the notation: a breakpoint on the
 * system words and one on the window's last message make every byte before
 * them a reusable prefix. The window only grows by appending, so each step
 * re-reads the previous step's prefix from the provider's cache instead of
 * repaying it. Two of the notation's four allowed breakpoints; providers
 * that ignore the field see plain text parts. */
const withCache = (messages: readonly { [key: string]: Json }[]): readonly { [key: string]: Json }[] => {
  const mark = (content: Json): Json =>
    typeof content === "string"
      ? [{ type: "text", text: content, cache_control: { type: "ephemeral" } }]
      : Array.isArray(content)
        ? content.map((part, at) =>
          at === content.length - 1 && typeof part === "object" && part !== null && !Array.isArray(part) && (part as { type?: Json }).type === "text"
            ? { ...(part as { [key: string]: Json }), cache_control: { type: "ephemeral" } }
            : part)
        : content
  return messages.map((message, at) => {
    const boundary = (at === 0 && message["role"] === "system") || at === messages.length - 1
    return boundary ? { ...message, content: mark(message["content"] as Json) } : message
  })
}

export type ChatModelOptions = Readonly<{
  protocol: Protocol
  key: string
  wire: string
  /** Endpoint override: the catalog's word wins over the dialect default. */
  baseUrl?: string
  maxOutput?: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
  /** The hosts a router runs this model on, in order — none other (the
   * catalog's pin; model/catalog.ts says what it was bought with). */
  upstream?: readonly string[]
  /** The transient's watch (model/model.ts): hears the pass as it forms;
   * unwired, the pass still streams and the fold still assembles. */
  listener?: Listener
  /** Tests inject their own fetch; production uses the platform's. */
  fetch?: typeof globalThis.fetch
  /** The model's input modalities (the catalog's `input_modalities`; text is the floor). */
  inputModalities?: readonly string[]
  /** One immutable context may cross the unreliable wire this many times.
   * A completed stream is still accepted exactly once. */
  maxAttempts: number
  /** The absolute wall of one attempt: bounds the whole request and its
   * streaming body, however actively it flows. */
  attemptTimeoutMs: number
  /** The silence wall of one attempt: a stream that yields nothing for this
   * long is presumed hung; every arriving chunk resets it. Silence, not
   * duration, is the sign of a dead wire — a long legitimate generation is
   * ended only by the absolute wall. */
  idleTimeoutMs: number
  /** The FIRST retry's delay; every further attempt doubles it up to the
   * cap (the transport canon's exponential backoff) — a real network
   * outage outlives any fixed knock-knock-knock, and a trapped pass has
   * no resume but the operator's next word, so the wire's patience is
   * the one place an outage may be outwaited. */
  retryDelayMs: number
  log?: Logger
}>

/** A body torn mid-stream surfaces as the platform's raw termination error,
 * never wrapped by the SDK — the same transient wire fault as a failed
 * connect, and retried the same way. */
export const TORN_STREAM_SIGNS = /\bterminated\b|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|socket hang up|premature close|other side closed|fetch failed|network (?:error|connection)|connection (?:lost|closed|reset|error)|socket (?:error|closed)/i

/** The error and its whole cause chain as one readable line: a wrapper's
 * generic words must not hide the socket fault underneath. */
const writtenCauseChain = (error: unknown): string => {
  const parts: string[] = []
  let held: unknown = error
  for (let depth = 0; depth < 8 && held !== undefined && held !== null; depth += 1) {
    parts.push(String(held))
    held = (held as { cause?: unknown }).cause
  }
  return parts.join(" <- ")
}

/** A chunk advances the stream when it carries any completion matter — a
 * non-empty delta field, a finish reason, or the closing usage word. */
const advances = (chunk: Json): boolean => {
  if (!CanonicalCodec.isRecord(chunk)) return false
  const record = chunk as { [key: string]: unknown }
  if (record["usage"] !== null && record["usage"] !== undefined) return true
  const choices = record["choices"]
  if (!Array.isArray(choices)) return false
  return choices.some((choice) => {
    if (choice === null || typeof choice !== "object") return false
    const held = choice as { [key: string]: unknown }
    if (held["finish_reason"] !== null && held["finish_reason"] !== undefined) return true
    const delta = held["delta"]
    if (delta === null || typeof delta !== "object") return false
    return Object.values(delta as { [key: string]: unknown }).some((value) =>
      value !== null && value !== undefined && value !== "")
  })
}

/** Exponential backoff with a cap: attempt 1 waits the base, each next
 * attempt doubles it, never past the cap. */
export const RETRY_DELAY_CAP_MS = 30_000
export const retryDelay = (base: number, attempt: number): number => Math.min(base * 2 ** (attempt - 1), RETRY_DELAY_CAP_MS)

export const retryable = (error: unknown): boolean => {
  if (error instanceof OpenAI.APIConnectionError) return true
  if (error instanceof OpenAI.APIError) {
    const directed = error.headers?.get("x-should-retry")
    if (directed === "true") return true
    if (directed === "false") return false
    if (error.status !== undefined) {
      return error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500
    }
    // a statusless APIError carried no HTTP verdict: it is wire-shaped, and
    // the torn-stream signs judge it like any raw termination error
    return TORN_STREAM_SIGNS.test(writtenCauseChain(error))
  }
  return TORN_STREAM_SIGNS.test(writtenCauseChain(error))
}

const wait = (milliseconds: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted === true) {
    reject(signal.reason)
    return
  }
  const timer = setTimeout(done, milliseconds)
  function done(): void {
    signal?.removeEventListener("abort", abort)
    resolve()
  }
  function abort(): void {
    clearTimeout(timer)
    reject(signal?.reason)
  }
  signal?.addEventListener("abort", abort, { once: true })
})

/** A provider may return response headers and then leave its body open
 * forever. SDK request timeouts commonly stop at those headers, so the
 * carrier races the whole stream fold against the attempt's signal. */
const interruptible = async <T>(operation: Promise<T>, signal: AbortSignal): Promise<T> => {
  if (signal.aborted) throw signal.reason
  let rejectAbort: ((reason: unknown) => void) | undefined
  const interrupted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
  const abort = (): void => rejectAbort?.(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  try {
    return await Promise.race([operation, interrupted])
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

export class ChatModel implements Model {
  readonly #options: ChatModelOptions
  readonly #client: OpenAI
  readonly #log: Logger

  constructor(options: ChatModelOptions) {
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0) throw new Error("maxAttempts must be a positive integer")
    if (!Number.isSafeInteger(options.attemptTimeoutMs) || options.attemptTimeoutMs <= 0) throw new Error("attemptTimeoutMs must be a positive integer")
    if (!Number.isSafeInteger(options.idleTimeoutMs) || options.idleTimeoutMs <= 0) throw new Error("idleTimeoutMs must be a positive integer")
    if (!Number.isSafeInteger(options.retryDelayMs) || options.retryDelayMs <= 0) throw new Error("retryDelayMs must be a positive integer")
    this.#options = options
    this.#log = options.log ?? Logger.silent("wire")
    const baseUrl = options.baseUrl ?? DIALECTS[options.protocol].baseUrl
    this.#client = new OpenAI({
      apiKey: options.key,
      timeout: options.attemptTimeoutMs,
      maxRetries: 0,
      ...(baseUrl === undefined ? {} : { baseURL: baseUrl }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    })
  }

  /** ONE road: every attempt STREAMS, and the fold assembles the neutral
   * response directly — the step receives one ModelResponse,
   * the watch hears it form. A torn stream is withdrawn whole. The carrier
   * may resend the same immutable context after a transient wire fault; it
   * never splices attempts and accepts the first whole stream exactly once. */
  async respond(modelRequest: ModelRequest, signal?: AbortSignal, observe = true): Promise<ModelResponse> {
    const options = this.#options
    const listener = observe ? options.listener : undefined
    const dialect = DIALECTS[options.protocol]
    const tools = wireTools(modelRequest.tools)
    const rendered = wireMessages(modelRequest, carrierOf(options.inputModalities ?? ["text"]))
    const wireRequest: { [key: string]: unknown } = {
      model: options.wire,
      messages: dialect.caches === true ? withCache(rendered) : rendered,
      stream: true,
      stream_options: { include_usage: true }, // the provider's final word on usage rides the last chunk
      ...(tools.length === 0 ? {} : { tools }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.reasoningEffort === undefined ? {} : { reasoning: { effort: options.reasoningEffort } }),
      ...(options.maxOutput === undefined ? {} : { [dialect.cap]: options.maxOutput }),
      ...(options.upstream === undefined || dialect.routing === undefined ? {} : { [dialect.routing]: { order: [...options.upstream], allow_fallbacks: false } }),
    }
    for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
      const started = Date.now()
      let accepting = true
      const attemptListener: Listener | undefined = listener === undefined
        ? undefined
        : (event) => { if (accepting) listener(event) }
      const deadline = new AbortController()
      const timer = setTimeout(
        () => deadline.abort(new DOMException("model attempt timed out", "TimeoutError")),
        options.attemptTimeoutMs,
      )
      const idle = (): void => deadline.abort(new DOMException("model stream went idle", "TimeoutError"))
      let idleTimer = setTimeout(idle, options.idleTimeoutMs)
      const attemptSignal = signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal])
      listener?.({ kind: "start" }) // the request leaves: the pre-flow window opens
      try {
        const folded = (async () => {
          const chunks = (await this.#client.chat.completions.create(wireRequest as never, { signal: attemptSignal })) as unknown as AsyncIterable<Json>
          const alive = (async function* (): AsyncIterable<Json> {
            for await (const chunk of chunks) {
              // The idle watch measures progress, not traffic: a dead upstream
              // dripping empty keep-alive chunks must not outlive the window.
              if (advances(chunk)) {
                clearTimeout(idleTimer)
                idleTimer = setTimeout(idle, options.idleTimeoutMs)
              }
              yield chunk
            }
          })()
          return foldStream(alive, attemptListener)
        })()
        const { response, unconsumed } = await interruptible(folded, attemptSignal)
        listener?.({ kind: "done" })
        if (Object.keys(unconsumed).length > 0) this.#log.warn("stream_unconsumed", { vendor: options.protocol, model: options.wire, fields: unconsumed })
        const usage = response.usage
        this.#log.info("respond", {
          vendor: options.protocol,
          model: options.wire,
          ms: Date.now() - started,
          ...(usage === undefined ? {} : { input: usage.inputTokens, output: usage.outputTokens }),
        })
        return response
      } catch (error) {
        listener?.({ kind: "abort" })
        if (signal?.aborted === true) {
          this.#log.info("wire_interrupted", { vendor: options.protocol, model: options.wire, attempt, ms: Date.now() - started })
          throw error
        }
        const timedOut = deadline.signal.aborted
        const written = `${options.protocol} ${options.wire}: ${String(error).slice(0, 300)}`
        if (OVERFLOW_SIGNS.test(written)) {
          this.#log.fault("wire_failed", { vendor: options.protocol, model: options.wire, ms: Date.now() - started, hint: String(error).slice(0, 200) })
          throw new ProcessorFault("context_overflow", "the compiled context exceeds the model window", { cause: error })
        }
        if (spendLimited(error)) {
          this.#log.fault("wire_spend_limited", { vendor: options.protocol, model: options.wire, ms: Date.now() - started, hint: String(error).slice(0, 200) })
          throw new ProcessorFault("spend_limit", "the provider refused the pass for spend, not rate: the account's cap or balance is exhausted and no wait mends it — the operator must raise it", { cause: error })
        }
        if ((timedOut || retryable(error)) && attempt < options.maxAttempts) {
          const waitMs = retryDelay(options.retryDelayMs, attempt)
          this.#log.warn("wire_retry", {
            vendor: options.protocol,
            model: options.wire,
            attempt,
            maxAttempts: options.maxAttempts,
            waitMs,
            ms: Date.now() - started,
            hint: String(error).slice(0, 200),
          })
          await wait(waitMs, signal)
          continue
        }
        this.#log.fault("wire_failed", { vendor: options.protocol, model: options.wire, ms: Date.now() - started, hint: String(error).slice(0, 200) })
        throw new Error(written)
      } finally {
        accepting = false
        clearTimeout(timer)
        clearTimeout(idleTimer)
      }
    }
    throw new Error("unreachable model attempt boundary")
  }
}
