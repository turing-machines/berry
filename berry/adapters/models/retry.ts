import { ContextOverflow, ModelUnavailable } from "../../model.ts"
import { isJsonObject } from "../../utils/json.ts"
import type { Logger } from "../../utils/log.ts"

/** THE retry mechanism of every model call (the owner's law, 2026-09-20: "retries must be SSOT for any model call",
 * provoked by a completion check admitted unchecked when its classifier did not answer within the bound). A road
 * states a policy as data and hands its one attempt to `retried`; no adapter holds a loop, a wait or a backoff of its
 * own, which tests/model-retry.test.ts refuses by reading the sources. Until this day the loop was written three
 * times (Responses, Messages, decisions), the same but for each SDK's error names, and every one of them read an
 * attempt's timeout as a broken connection.
 *
 * The import law (scripts/arch-check.ts) admits this file to the three roads and reads every other model adapter for
 * the makings of a loop, as the test does. It imports no node module: the wait is the global timer, the identity the
 * global crypto, so no road needs node:timers/promises or node:crypto for a retry, and the law admits them to none.
 *
 * Live sessions (gemini/live-session.ts, remote/live-session.ts) are not calls: a duplex socket that lost its wire
 * redials by its own protocol, within a recovery window and from the machine's record, and a realtime session
 * (openai/realtime-session.ts) ends with its wire. They stay outside this mechanism by design. */

/** Exponential transport backoff with jitter. Retry-After is a server minimum,
 * not a reason to exceed the caller's remaining retry budget. */
export class RetryBackoff {
  readonly #random: () => number
  readonly #now: () => number
  constructor(random: () => number = Math.random, now: () => number = Date.now) { this.#random = random; this.#now = now }

  delay(attempt: number, headers?: Headers): number {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("invalid retry attempt")
    const ceiling = Math.min(500 * 2 ** Math.min(attempt - 1, 16), 30000)
    const exponential = Math.round(ceiling * (.8 + .2 * this.#random()))
    const hint = headers?.get("retry-after")?.trim()
    if (!hint) return exponential
    const seconds = /^\d+(?:\.\d+)?$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - this.#now()
    return Number.isFinite(seconds) && seconds >= 0 ? Math.max(exponential, Math.ceil(seconds)) : exponential
  }
}

/** Why a next attempt may outlive the failure: the router found no endpoint, the host is rate limited, the server
 * failed, the connection broke, the attempt ran past its clock. */
export type RetryReason = "route" | "rate" | "server" | "connection" | "timeout"

/** A road's reading of one failure. `headers` carry the provider's Retry-After; `freshKey` says the operation's
 * identity is spent (a replay the gateway could not resolve) and the next attempt rides a new one. */
export type RetryFailure = Readonly<{ reason: RetryReason; headers?: Headers | undefined; freshKey?: boolean }>

/** The one shape a retry is observed in, on every road, as `model.retry`; the attempt that ends the retries says the
 * same with the bound that ended them, as `model.retry.exhausted`. Each attempt's transport (bytes, status, timing)
 * is model-diagnostics' `model.http.*`, numbered alike. */
export type RetryObservation = Readonly<{ attempt: number; maxAttempts: number; reason: RetryReason; waitMs: number; elapsedMs: number; patienceMs: number; freshKey?: true }>

export type RetryClock = Readonly<{ now: () => number; sleep: (ms: number, signal?: AbortSignal) => Promise<void> }>

export type RetryPolicy = Readonly<{
  /** The count of attempts, the first among them. */
  maxAttempts: number
  /** The wall for retrying, from the first attempt's start: a wait that would end past it is not begun, a provider's
   * Retry-After included, so the hint is honoured and never past the patience. Absent or 0, only the count bounds. */
  patienceMs?: number | undefined
  /** One attempt's clock, armed by the loop and handed to the attempt as its signal; its fall is the `timeout`
   * reason and is retried like any other (a slow classifier answer was simply lost before 2026-09-20). A road whose
   * SDK holds the attempt's clock (the wait for the response's head; a stream's body is bounded by the walls, never
   * by this) leaves it absent and reads the SDK's timeout in `failure`. */
  timeoutMs?: number | undefined
  /** Which failures a next attempt may outlive. Undefined is the request's own fault or a result in disguise, thrown
   * as it is. A road that hands parts of a generation downstream before its end answers undefined once a part has
   * left: the rule is the road's, the loop knows nothing of streams. */
  failure: (error: unknown) => RetryFailure | undefined
  /** The caller's abort ends the attempt and the wait at once, as the caller's own: never retried, never wrapped,
   * never a failure of the model. */
  signal?: AbortSignal | undefined
  /** The road's existing observer: the log its observation (model-diagnostics) handed it. */
  log: Pick<Logger, "warn">
  backoff?: RetryBackoff
  clock?: RetryClock
}>

const REAL: RetryClock = {
  now: () => performance.now(),
  sleep: (ms, signal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) { reject(signal.reason); return }
    const abort = (): void => { clearTimeout(timer); reject(signal!.reason) }
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve() }, ms)
    signal?.addEventListener("abort", abort, { once: true })
  }),
}

/** The statuses a next attempt may outlive, the same on every HTTP road: the request timed out, the operation is
 * unresolved or the host is rate limited; the server failed (529, an overloaded API, among them). Any other refusal
 * (400, 401, 404, 422) is the request's own fault. */
export const statusReason = (status: number): "rate" | "server" | undefined =>
  status === 408 || status === 409 || status === 429 ? "rate" : status >= 500 ? "server" : undefined

/** A Berry gateway's own word on a refusal (the Cloud's inference edge, and the error frame that ends its stream in
 * the terminal frame's place): `{ code, retryable }`. The gateway dispatches an operation to its provider once, so
 * an identity it could not resolve, or whose attempt it says a next one may outlive (the provider's answer malformed,
 * failed or cut before a result: nothing was delivered), is spent, and the next attempt rides a fresh one; the spent
 * operation stays the gateway's to price. Phone 2026-09-20T00:22Z: the gateway named a provider's terminal frame
 * without usage the caller's fault and final, and a task died on one attempt after 165 s. Any other refusal is read
 * by the road's own rules. */
export const gatewayFailure = (status: number | undefined, error: unknown, headers?: Headers): RetryFailure | undefined => {
  if (!isJsonObject(error)) return undefined
  if (status === 409 && error["code"] === "operation_unresolved") return { reason: "rate", headers, freshKey: true }
  return error["retryable"] === true ? { reason: (status === undefined ? undefined : statusReason(status)) ?? "server", headers, freshKey: true } : undefined
}

/** What a failure says of itself in a bounded word a person may read, never its message, which may echo input or a
 * credential, and never a status, which the stable explanation leaves to the cause: a code of the identifier kind, a
 * provider's (`server_error`) or a gateway's (`invalid_provider_usage`). */
const failureCode = (error: unknown): string =>
  error instanceof Error && "code" in error && typeof error.code === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(error.code) ? `, ${error.code}` : ""

/** A refusal of the request's size, in any road's spelling: a Berry gateway's `context_overflow`, OpenAI's
 * `context_length_exceeded`, or a 400/413/422 whose words say the input exceeds the window (the router: "maximum
 * context length is M tokens. However, you requested about R tokens (I of text input, O in the output)"; Anthropic:
 * "prompt is too long: R tokens > M maximum"). One reader for every road, read where the loop ends, so no adapter
 * spells it; the window it names is the INPUT that fits (the context less the output the request reserved), and is
 * absent when the refusal did not say. Stan staging trace 2026-09-23: the gateway named such a refusal
 * `provider_outcome_unknown` and the task that met it died instead of shrinking its window. */
const OVERFLOW_WORDS = /context[ _-]?length|context window|maximum context|prompt is too long|too many (?:input )?tokens|input (?:is )?too long|exceeds? the (?:model'?s? )?(?:context|maximum)/i
const OVERFLOW_CODES: ReadonlySet<string> = new Set(["context_overflow", "context_length_exceeded"])
const said = (value: unknown): readonly unknown[] => isJsonObject(value) ? [value["code"], value["type"], value["message"], ...said(value["error"])] : []
export const contextOverflow = (error: unknown): ContextOverflow | undefined => {
  if (error instanceof ContextOverflow) return error
  if (!(error instanceof Error)) return undefined
  const status = "status" in error && typeof error.status === "number" ? error.status : undefined
  const fields = ["code" in error ? error.code : undefined, ...("error" in error ? said(error.error) : [])]
  const words = [error.message, ...fields].filter((part): part is string => typeof part === "string").join(" ")
  const typed = fields.some(field => typeof field === "string" && OVERFLOW_CODES.has(field))
  if (!typed && !((status === 400 || status === 413 || status === 422) && OVERFLOW_WORDS.test(words))) return undefined
  const routed = /maximum context length is (\d+) tokens[\s\S]*?(\d+) in the output/i.exec(words)
  const prompt = /too long:\s*\d+ tokens? > (\d+)/i.exec(words)
  const window = routed !== null ? Number(routed[1]) - Number(routed[2]) : prompt !== null ? Number(prompt[1]) : undefined
  return new ContextOverflow(`the model provider refused the request: its input does not fit the model's window${window !== undefined && window > 0 ? ` of ${window} input tokens` : ""}`, window, { cause: error })
}

/** A broken transport, however undici surfaces it: the raw fetch failure, or its cause's code. An SDK's own wrapper
 * is its road's to name. */
export const brokenTransport = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const cause = error.cause
  if (cause instanceof Error && "code" in cause && typeof cause.code === "string" && /^(?:UND_ERR_[A-Z_]+|E[A-Z]+)$/.test(cause.code)) return true
  return error instanceof TypeError && /fetch failed|terminated|network|socket/i.test(error.message)
}

/** One model call: the attempt, again while the policy lets a next one outlive the failure. An attempt is told its
 * number, its signal (the caller's and the attempt's clock as one) and the operation's identity, which is kept across
 * the attempts so a replay cannot mint a second paid operation; a road with no such header ignores it. Retries that
 * end without an answer end as ModelUnavailable with the last failure as its cause; everything else is thrown as met. */
export const retried = async <T>(attempt: (n: number, signal: AbortSignal, key: string) => Promise<T>, policy: RetryPolicy): Promise<T> => {
  const clock = policy.clock ?? REAL
  const backoff = policy.backoff ?? new RetryBackoff()
  const patienceMs = policy.patienceMs === undefined || policy.patienceMs <= 0 ? Infinity : policy.patienceMs
  const caller = policy.signal
  const started = clock.now()
  let key = crypto.randomUUID()
  for (let n = 1; ; n++) {
    caller?.throwIfAborted()
    const timeout = new AbortController()
    const over = new AbortController()
    if (policy.timeoutMs !== undefined) void clock.sleep(policy.timeoutMs, over.signal).then(() => timeout.abort(new DOMException("the attempt ran past its clock", "TimeoutError")), () => undefined)
    let error: unknown
    let failure: RetryFailure | undefined
    try {
      return await attempt(n, caller === undefined ? timeout.signal : AbortSignal.any([caller, timeout.signal]), key)
    } catch (caught) {
      if (caller?.aborted === true) throw caught
      error = caught
      failure = timeout.signal.aborted ? { reason: "timeout" } : policy.failure(caught)
    } finally { over.abort() }
    if (failure === undefined) throw contextOverflow(error) ?? error
    const waitMs = backoff.delay(n, failure.headers)
    const elapsedMs = clock.now() - started
    const observation: RetryObservation = { attempt: n, maxAttempts: policy.maxAttempts, reason: failure.reason, waitMs, elapsedMs: Math.round(elapsedMs), patienceMs, ...(failure.freshKey === true ? { freshKey: true } : {}) }
    const bound = n >= policy.maxAttempts ? "attempts" : elapsedMs + waitMs > patienceMs ? "patience" : undefined
    if (bound !== undefined) {
      policy.log.warn("model.retry.exhausted", { ...observation, bound })
      // The reason rides the failure to whoever reads it, a failed task's ending among them: why, and which bound.
      throw new ModelUnavailable(error, `${failure.reason}${failureCode(error)}, ${bound === "attempts" ? `${n} attempts` : `${Math.round(elapsedMs / 1000)} s of patience`}`)
    }
    if (failure.freshKey === true) key = crypto.randomUUID()
    policy.log.warn("model.retry", observation)
    await clock.sleep(waitMs, caller)
  }
}
