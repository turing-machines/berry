import { isJsonObject, type Json } from "../../../utils/json.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import type { Logger, WireSink } from "../../../utils/log.ts"
import { classifierAnswers, type Classified, type Classifier, type ClassifierQuestions, type Usage } from "../../../model.ts"
import { observeClassification } from "../model-diagnostics.ts"
import { brokenTransport, gatewayFailure, retried, statusReason, type RetryFailure } from "../retry.ts"

/** The System One road: one POST of `{model, state, questions}`, one JSON answer of `{answers, usage}`. The router
 * serves it at its decisions endpoint (alpha, 2026-09-18) and a Cloud gateway at `<base>/decisions`; TypeSafe's own
 * endpoint takes the same body, so the road is the vendor's wire and not the router's. */
export const ROUTER_DECISIONS = "https://openrouter.ai/api/alpha"

export type ClassifierModelOptions = Readonly<{
  provider: "openrouter"
  key: string
  model: string
  /** The base URL the road hangs off: `<endpoint>/decisions`; the router's alpha base by default. */
  endpoint?: string
  maxRequestBytes: number
  /** The road's retry policy (adapters/models/retry.ts): the attempts, one attempt's clock, whose fall is retried
   * like a rate, server or connection failure, and the wall for retrying at all. */
  maxAttempts: number
  timeoutMs: number
  patienceMs?: number
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink
}>

export class ClassifierFailure extends Error {
  readonly status: number
  readonly headers: Headers
  /** The refusal's `error` member where the body is a JSON mapping that holds one: a gateway's own word. */
  readonly refusal: Json | undefined
  constructor(status: number, body: string, headers: Headers) {
    super(`classification refused (${status}): ${body.slice(0, 400)}`)
    this.name = "ClassifierFailure"
    this.status = status
    this.headers = headers
    try { const parsed: unknown = parseJson(body, { repair: false }); this.refusal = isJsonObject(parsed) ? parsed["error"] : undefined } catch { this.refusal = undefined }
  }
}

/** What a next attempt may outlive on this road: a gateway's own word first (an operation it could not resolve or
 * says may be attempted again rides a fresh identity; by status alone a replay met 409 until the attempts ended),
 * then a refusal by its status, the provider's Retry-After with it, and a broken transport. The attempt's clock is
 * the loop's, so its fall is the loop's to name. */
const failure = (error: unknown): RetryFailure | undefined => {
  if (error instanceof ClassifierFailure) {
    if (isJsonObject(error.refusal) && error.refusal["retryable"] === false) return undefined
    const reason = statusReason(error.status)
    return gatewayFailure(error.status, error.refusal, error.headers) ?? (reason === undefined ? undefined : { reason, headers: error.headers })
  }
  return brokenTransport(error) ? { reason: "connection" } : undefined
}

/** Classifies through the System One wire. Every question of a call is answered by one forward pass on the road, so the
 * call is one HTTP exchange, retried as a whole within the attempts and the patience under one idempotency key. */
export class ClassifierModel implements Classifier {
  readonly #options: ClassifierModelOptions
  readonly #url: string

  constructor(options: ClassifierModelOptions) {
    for (const key of ["maxRequestBytes", "maxAttempts", "timeoutMs"] as const) if (!Number.isSafeInteger(options[key]) || options[key] <= 0) throw new Error(`${key} must be a positive integer`)
    if (options.model === "") throw new Error("a classifier names its wire id")
    this.#options = options
    this.#url = `${(options.endpoint ?? ROUTER_DECISIONS).replace(/\/$/, "")}/decisions`
  }

  classify(state: Json, questions: ClassifierQuestions, signal?: AbortSignal): Promise<Classified> {
    const options = this.#options
    const body = JSON.stringify({ model: options.model, state, questions })
    const bytes = Buffer.byteLength(body)
    if (bytes > options.maxRequestBytes) throw new Error(`classification request of ${bytes} bytes exceeds the ${options.maxRequestBytes} byte bound`)
    // The policy of the road: the whole exchange again, within the attempts and the patience, each attempt under its
    // own clock and all of them under the one operation identity the loop keeps.
    return observeClassification({ ...options, questions: Object.keys(questions).length, stateBytes: Buffer.byteLength(JSON.stringify(state)), ...(signal === undefined ? {} : { signal }) }, (fetch, log) => retried(async (_attempt, active, operation) => {
      const response = await fetch(this.#url, {
        method: "POST", body, redirect: "error",
        headers: { authorization: `Bearer ${options.key}`, "content-type": "application/json", "idempotency-key": operation },
        signal: active,
      })
      const text = await response.text()
      if (!response.ok) throw new ClassifierFailure(response.status, text, response.headers)
      return { id: classificationId(text), classified: this.#classified(questions, text) }
    }, { maxAttempts: options.maxAttempts, patienceMs: options.patienceMs, timeoutMs: options.timeoutMs, failure, signal, log }))
  }

  /** The answer as the contract admits it: the answers checked against the questions, the usage in the record's
   * own vector under the catalog's wire id (the road answers with its dated permaslug). */
  #classified(questions: ClassifierQuestions, text: string): Classified {
    let parsed: unknown
    try { parsed = parseJson(text, { repair: false }) } catch { throw new Error("the classifier road answered with something other than JSON") }
    if (!isJsonObject(parsed)) throw new Error("the classifier road answered with something other than a mapping")
    const answers = classifierAnswers(questions, parsed["answers"])
    const held = parsed["usage"]
    const count = (value: unknown): number | undefined => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined
    const input = isJsonObject(held) ? count(held["input_tokens"]) : undefined
    const usage: Usage | undefined = input === undefined ? undefined : { input, output: (isJsonObject(held) ? count(held["output_tokens"]) : undefined) ?? 0, model: this.#options.model }
    return { answers, ...(usage === undefined ? {} : { usage }) }
  }
}

const classificationId = (text: string): string | undefined => {
  try { const parsed: unknown = parseJson(text, { repair: false }); return isJsonObject(parsed) && typeof parsed["id"] === "string" ? parsed["id"] : undefined } catch { return undefined }
}
