import { setTimeout as delay } from "node:timers/promises"
import { randomUUID } from "node:crypto"
import { isJsonObject, type Json } from "../../../utils/json.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import type { Logger, WireSink } from "../../../utils/log.ts"
import { ModelUnavailable, decisionAnswers, type Decided, type Decision, type DecisionQuestions, type Usage } from "../../../model.ts"
import { observeDecision } from "../model-diagnostics.ts"
import { RetryBackoff } from "../responses/retry-backoff.ts"

/** The System One road: one POST of `{model, state, questions}`, one JSON answer of `{answers, usage}`. The router
 * serves it at its decisions endpoint (alpha, 2026-09-18) and a Cloud gateway at `<base>/decisions`; TypeSafe's own
 * endpoint takes the same body, so the road is the vendor's wire and not the router's. */
export const ROUTER_DECISIONS = "https://openrouter.ai/api/alpha"

export type DecisionModelOptions = Readonly<{
  provider: "openrouter"
  key: string
  model: string
  /** The base URL the road hangs off: `<endpoint>/decisions`; the router's alpha base by default. */
  endpoint?: string
  maxRequestBytes: number
  maxAttempts: number
  timeoutMs: number
  /** Wall bound on retrying a rate, server or connection failure with capped backoff; maxAttempts bounds the count. */
  patienceMs?: number
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink
}>

/** A failure the next attempt may outlive, by status: the host is rate limited, the operation unresolved, the
 * request timed out or the server failed. A refused body (400, 401, 404, 422) is the request's own fault. */
const retryable = (status: number): "rate" | "server" | undefined =>
  status === 408 || status === 409 || status === 429 ? "rate" : status >= 500 ? "server" : undefined

/** A broken transport, however undici surfaces it. */
const brokenTransport = (error: unknown): boolean => error instanceof TypeError && /fetch failed|terminated|network|socket/i.test(error.message)
  || (error instanceof Error && error.cause instanceof Error && "code" in error.cause && typeof error.cause.code === "string" && /^(?:UND_ERR_[A-Z_]+|E[A-Z]+)$/.test(error.cause.code))

export class DecisionFailure extends Error {
  readonly status: number
  constructor(status: number, body: string) {
    super(`decision refused (${status}): ${body.slice(0, 400)}`)
    this.name = "DecisionFailure"
    this.status = status
  }
}

/** Decides through the System One wire. Every question of a call is answered by one forward pass on the road, so the
 * call is one HTTP exchange, retried as a whole within the attempts and the patience under one idempotency key. */
export class DecisionModel implements Decision {
  readonly #options: DecisionModelOptions
  readonly #url: string

  constructor(options: DecisionModelOptions) {
    for (const key of ["maxRequestBytes", "maxAttempts", "timeoutMs"] as const) if (!Number.isSafeInteger(options[key]) || options[key] <= 0) throw new Error(`${key} must be a positive integer`)
    if (options.model === "") throw new Error("a decision model names its wire id")
    this.#options = options
    this.#url = `${(options.endpoint ?? ROUTER_DECISIONS).replace(/\/$/, "")}/decisions`
  }

  decide(state: Json, questions: DecisionQuestions, signal?: AbortSignal): Promise<Decided> {
    const options = this.#options
    const body = JSON.stringify({ model: options.model, state, questions })
    const bytes = Buffer.byteLength(body)
    if (bytes > options.maxRequestBytes) throw new Error(`decision request of ${bytes} bytes exceeds the ${options.maxRequestBytes} byte bound`)
    return observeDecision({ ...options, questions: Object.keys(questions).length, stateBytes: Buffer.byteLength(JSON.stringify(state)), ...(signal === undefined ? {} : { signal }) }, async (fetch, log) => {
      const operation = randomUUID()
      const patience = options.patienceMs === undefined || options.patienceMs <= 0 ? Infinity : options.patienceMs
      const started = performance.now()
      const backoff = new RetryBackoff()
      for (let attempt = 1; ; attempt++) {
        let reason: "rate" | "server" | "connection" | undefined
        let headers: Headers | undefined
        let failure: unknown
        try {
          const clock = AbortSignal.timeout(options.timeoutMs)
          const response = await fetch(this.#url, {
            method: "POST", body, redirect: "error",
            headers: { authorization: `Bearer ${options.key}`, "content-type": "application/json", "idempotency-key": operation },
            signal: signal === undefined ? clock : AbortSignal.any([signal, clock]),
          })
          const text = await response.text()
          if (response.ok) return { id: decisionId(text), decided: this.#decided(questions, text) }
          headers = response.headers
          reason = retryable(response.status)
          failure = new DecisionFailure(response.status, text)
        } catch (error) {
          if (signal?.aborted === true) throw error
          if (!brokenTransport(error) && !(error instanceof Error && error.name === "TimeoutError")) throw error
          reason = "connection"
          failure = error
        }
        const waitMs = backoff.delay(attempt, headers)
        if (reason === undefined || attempt >= options.maxAttempts || (Number.isFinite(patience) && performance.now() - started + waitMs > patience)) {
          if (reason !== undefined) throw new ModelUnavailable(failure)
          throw failure
        }
        log.warn("model.retry", { attempt, maxAttempts: options.maxAttempts, reason, waitMs, patienceMs: patience })
        await delay(waitMs, undefined, signal === undefined ? undefined : { signal })
      }
    })
  }

  /** The answer as the contract admits it: the answers checked against the questions, the usage in the record's
   * own vector under the catalog's wire id (the road answers with its dated permaslug). */
  #decided(questions: DecisionQuestions, text: string): Decided {
    let parsed: unknown
    try { parsed = parseJson(text, { repair: false }) } catch { throw new Error("the decision road answered with something other than JSON") }
    if (!isJsonObject(parsed)) throw new Error("the decision road answered with something other than a mapping")
    const answers = decisionAnswers(questions, parsed["answers"])
    const held = parsed["usage"]
    const count = (value: unknown): number | undefined => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined
    const input = isJsonObject(held) ? count(held["input_tokens"]) : undefined
    const usage: Usage | undefined = input === undefined ? undefined : { input, output: (isJsonObject(held) ? count(held["output_tokens"]) : undefined) ?? 0, model: this.#options.model }
    return { answers, ...(usage === undefined ? {} : { usage }) }
  }
}

const decisionId = (text: string): string | undefined => {
  try { const parsed: unknown = parseJson(text, { repair: false }); return isJsonObject(parsed) && typeof parsed["id"] === "string" ? parsed["id"] : undefined } catch { return undefined }
}
