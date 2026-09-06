import { Logger } from "../utils/log.ts"
import type { Response } from "openai/resources/responses/responses"
import type { Context, Generation } from "../processor/model.ts"

type Options = Readonly<{
  provider: string
  model: string
  context: Context
  fetch: typeof globalThis.fetch
  log?: Logger
  signal?: AbortSignal
}>

/** Allowlisted transport metadata: provider errors may echo credentials or input. */
const modelError = (error: unknown): Readonly<Record<string, unknown>> => {
  if (!(error instanceof Error)) return { name: "UnknownError" }
  return {
    name: error.name,
    ...(error.cause instanceof Error && "code" in error.cause && typeof error.cause.code === "string" && /^(?:UND_ERR_[A-Z_]+|E[A-Z]+)$/.test(error.cause.code) ? { causeCode: error.cause.code } : {}),
    ...("status" in error && typeof error.status === "number" ? { status: error.status } : {}),
    ...("request_id" in error && typeof error.request_id === "string" ? { requestId: error.request_id } : {}),
  }
}

export const observeGeneration = async (
  options: Options,
  run: (fetch: typeof globalThis.fetch, log: Logger) => Promise<Readonly<{ completion: Response; generation: Generation }>>,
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
    textBytes: Buffer.byteLength(context.system) + context.messages.reduce((sum, message) => sum + message.content.reduce((bytes, part) => bytes + (part.kind === "text" ? Buffer.byteLength(part.text) : 0), 0), 0),
    dataBytes: context.messages.reduce((sum, message) => sum + message.content.reduce((bytes, part) => bytes + (part.kind === "data" ? part.data.length : 0), 0), 0),
  }))
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const attempt = ++attempts
    const began = performance.now()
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
      return response
    } catch (error) {
      log[signal?.aborted === true ? "info" : "warn"]("model.http.failed", { attempt, ms: performance.now() - began, ...modelError(error) })
      throw error
    }
  }
  try {
    const { completion, generation } = await run(fetch, log)
    const usage = completion.usage
    log[generation.finishReason === "limit" ? "warn" : "info"]("model.generate.end", () => ({
      ms: performance.now() - started,
      attempts,
      completionId: completion.id,
      finishReason: generation.finishReason,
      continuationBytes: generation.continuation?.data.length ?? 0,
      calls: generation.items.flatMap((item) => item.kind === "call" ? [item.tool] : []),
      textBytes: generation.items.reduce((total, item) => total + (item.kind === "text" ? Buffer.byteLength(item.text) : 0), 0),
      dataBytes: generation.items.reduce((total, item) => total + (item.kind === "data" ? item.data.length : 0), 0),
      ...(usage == null ? {} : { usage: {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        totalTokens: usage.total_tokens,
        cachedTokens: usage.input_tokens_details?.cached_tokens,
        reasoningTokens: usage.output_tokens_details?.reasoning_tokens,
      } }),
    }))
    return generation
  } catch (error) {
    log[signal?.aborted === true ? "info" : "warn"](signal?.aborted === true ? "model.generate.cancelled" : "model.generate.failed", { ms: performance.now() - started, attempts, ...modelError(error) })
    throw error
  }
}
