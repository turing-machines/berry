import { Logger, type WireRecord, type WireSink } from "../../utils/log.ts"
import { errorMessage } from "../../utils/errors.cjs"
import type { Context, Classified, Generation } from "../../model.ts"
import { contextInstructions } from "../../model.ts"

type Options = Readonly<{
  provider: string
  model: string
  context: Context
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink
  signal?: AbortSignal
}>

/** Allowlisted transport metadata: provider and transport errors may echo credentials or input, so a failure keeps
 * its name, the name and transport code of its cause, its status, its request identity and a code of the identifier
 * kind (a provider's `server_error`, a gateway's `invalid_provider_usage`; 2026-09-20: a generation lost after 165 s
 * was logged as `name: "Error"` and nothing else); never a message. */
const modelError = (error: unknown): Readonly<Record<string, unknown>> => {
  if (!(error instanceof Error)) return { name: "UnknownError" }
  const transport = "status" in error ? error : error.cause instanceof Error ? error.cause : error
  return {
    name: error.name,
    ...(error.cause instanceof Error ? { causeName: error.cause.name } : {}),
    ...(error.cause instanceof Error && "code" in error.cause && typeof error.cause.code === "string" && /^(?:UND_ERR_[A-Z_]+|E[A-Z]+)$/.test(error.cause.code) ? { causeCode: error.cause.code } : {}),
    ...("status" in transport && typeof transport.status === "number" ? { status: transport.status } : {}),
    ...("code" in transport && typeof transport.code === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(transport.code) ? { code: transport.code } : {}),
    ...("requestID" in transport && typeof transport.requestID === "string" ? { requestId: transport.requestID } : {}),
  }
}

/** What one provider exchange said of itself, in the adapter's own words, for the fold: the completion's identity and
 * status, the raw byte length of each call's argument text as the provider sent it, before any reading, and the
 * provider's token count. */
export type GenerationExchange = Readonly<{
  id?: string | undefined
  status?: string | undefined
  incomplete?: string | undefined
  calls: readonly Readonly<{ tool: string; argumentBytes: number }>[]
  /** The provider's output items as it sent them, each its type and the characters it carried, so a generation that
   * came to nothing is read from the log: six in a row ended `stop` with 75 to 101 output tokens, no words and no
   * call, and the line said only `textBytes: 0` (2026-09-20T03:40Z). */
  output?: readonly string[] | undefined
  usage?: Readonly<{ inputTokens: number; outputTokens: number; totalTokens?: number | undefined; cachedTokens?: number | undefined; reasoningTokens?: number | undefined }> | undefined
}>

/** The transport seen once for every road: each attempt's bytes out, status and timing in the log, the bodies in the
 * wire directory when one is open, a failure by its allowlisted name. */
const observedFetch = (options: Pick<Options, "fetch" | "wire" | "signal">, exchange: Pick<WireRecord, "provider" | "model" | "request" | "turn">, log: Logger, count: () => number): typeof globalThis.fetch => async (input, init) => {
    const attempt = count()
    const began = performance.now()
    const requestBody = typeof init?.body === "string" ? init.body : ""
    log[attempt === 1 ? "debug" : "warn"](attempt === 1 ? "model.http.begin" : "model.http.retry", () => ({ attempt, ...(typeof init?.body === "string" ? { requestBytes: Buffer.byteLength(init.body) } : {}) }))
    try {
      const response = await options.fetch(input, init)
      log[response.ok ? "debug" : "warn"]("model.http.end", {
        attempt,
        status: response.status,
        headersMs: performance.now() - began,
        requestId: response.headers.get("x-request-id"),
        retryAfter: response.headers.get("retry-after"),
      })
      if (options.wire !== undefined) {
        const wire = options.wire
        const capture = (responseBody: string): void => wire.capture({ ...exchange, attempt, requestBody, status: response.status, responseBody })
        // A streamed body is read by the SDK as it arrives; the copy is captured when the stream ends, or aborts.
        if (/^text\/event-stream/.test(response.headers.get("content-type") ?? "")) void response.clone().text().then(capture, (error: unknown) => wire.capture({ ...exchange, attempt, requestBody, error: errorMessage(error) }))
        else capture(await response.clone().text())
      }
      return response
    } catch (error) {
      log[options.signal?.aborted === true ? "info" : "warn"]("model.http.failed", { attempt, ms: performance.now() - began, ...modelError(error) })
      options.wire?.capture({ ...exchange, attempt, requestBody, error: errorMessage(error) })
      throw error
    }
  }

export const observeGeneration = async (
  options: Options,
  run: (fetch: typeof globalThis.fetch, log: Logger) => Promise<Readonly<{ exchange: GenerationExchange; generation: Generation }>>,
): Promise<Generation> => {
  const { context, signal } = options
  const log = (options.log ?? Logger.silent("model")).with({ provider: options.provider, model: options.model, request: context.request, turn: context.messages.length })
  const started = performance.now()
  let attempts = 0
  log.debug("model.generate.begin", () => ({
    messages: context.messages.length,
    tools: context.tools.length,
    visibleAddresses: context.addresses.length,
    continuationBytes: context.messages.reduce((sum, message) => sum + (message.role === "assistant" ? message.continuation?.data.length ?? 0 : 0), 0),
    textBytes: Buffer.byteLength(contextInstructions(context)) + context.messages.reduce((sum, message) => sum + message.content.reduce((bytes, part) => bytes + (part.kind === "text" ? Buffer.byteLength(part.text) : 0), 0), 0),
    dataBytes: context.messages.reduce((sum, message) => sum + message.content.reduce((bytes, part) => bytes + (part.kind === "data" ? part.data.length : 0), 0), 0),
  }))
  const exchange = { provider: options.provider, model: options.model, request: context.request, turn: context.messages.length }
  const fetch = observedFetch(options, exchange, log, () => ++attempts)
  try {
    const { exchange, generation } = await run(fetch, log)
    log[generation.finishReason === "limit" ? "warn" : "info"]("model.generate.end", () => ({
      ms: performance.now() - started,
      attempts,
      completionId: exchange.id,
      finishReason: generation.finishReason,
      ...(exchange.status === undefined ? {} : { status: exchange.status }),
      ...(exchange.incomplete === undefined ? {} : { incomplete: exchange.incomplete }),
      continuationBytes: generation.continuation?.data.length ?? 0,
      calls: exchange.calls,
      ...(exchange.output === undefined ? {} : { output: exchange.output }),
      textBytes: generation.items.reduce((total, item) => total + (item.kind === "text" ? Buffer.byteLength(item.text) : 0), 0),
      dataBytes: generation.items.reduce((total, item) => total + (item.kind === "data" ? item.data.length : 0), 0),
      ...(exchange.usage === undefined ? {} : { usage: exchange.usage }),
    }))
    return generation
  } catch (error) {
    log[signal?.aborted === true ? "info" : "warn"](signal?.aborted === true ? "model.generate.cancelled" : "model.generate.failed", { ms: performance.now() - started, attempts, ...modelError(error) })
    throw error
  }
}

type ClassificationOptions = Readonly<{
  provider: string
  model: string
  /** The frame's request the classification serves, when one does; the wire files the exchange under it. */
  request?: string
  questions: number
  stateBytes: number
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink
  signal?: AbortSignal
}>

/** One classification, observed as a generation is: the call's size in, the road's identity and count out, every attempt's
 * transport in between, so a fold reads classifications and generations from the same lines. */
export const observeClassification = async (
  options: ClassificationOptions,
  run: (fetch: typeof globalThis.fetch, log: Logger) => Promise<Readonly<{ id?: string | undefined; classified: Classified }>>,
): Promise<Classified> => {
  const log = (options.log ?? Logger.silent("model")).with({ provider: options.provider, model: options.model })
  const started = performance.now()
  let attempts = 0
  log.debug("model.classify.begin", { questions: options.questions, stateBytes: options.stateBytes })
  const fetch = observedFetch(options, { provider: options.provider, model: options.model, request: options.request ?? "classification", turn: options.questions }, log, () => ++attempts)
  try {
    const { id, classified } = await run(fetch, log)
    log.info("model.classify.end", () => ({ ms: performance.now() - started, attempts, ...(id === undefined ? {} : { classificationId: id }), answers: Object.keys(classified.answers).length,
      ...(classified.usage === undefined ? {} : { usage: { inputTokens: classified.usage.input, outputTokens: classified.usage.output } }) }))
    return classified
  } catch (error) {
    log[options.signal?.aborted === true ? "info" : "warn"](options.signal?.aborted === true ? "model.classify.cancelled" : "model.classify.failed", { ms: performance.now() - started, attempts, ...modelError(error) })
    throw error
  }
}
