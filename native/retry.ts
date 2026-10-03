import type { Outcome } from '../machine/control/call.ts'
import type { APIError, InterruptedInference, Retry } from '../machine/models/error.ts'

// A lost connection commonly outlasts a provider-side hiccup. The same three
// attempts therefore span about half a minute instead of seven seconds.
export const modelRetryPolicy = Object.freeze({ max_retries: 3, initial_delay_ms: 1000,
  connection: Object.freeze({ initial_delay_ms: 5000 }),
  rate_limit: Object.freeze({ max_retries: 5, initial_delay_ms: 15000, max_delay_ms: 60000 }) })
export const generationFeedbackPolicy = Object.freeze({ max_retries: 2 })

export function modelRetry(received: Readonly<{ id: string; outcome: Outcome }>, previous?: Retry): Retry | undefined {
  const { outcome } = received, error = (outcome.content as APIError | InterruptedInference | null)?.error
  if (outcome.status !== 'failed') return undefined
  // Host loss does not spend the provider-failure retry counter. Both recovery
  // and fresh inference spend the existing durable shared call allowance.
  // Preserve an accepted provider wait too: reboot cannot shorten Retry-After.
  if (error?.type === 'interrupted_inference') return previous ?? {attempt: 0, delay_ms: 0}
  const attempt = (previous?.attempt ?? 0) + 1
  const policy = error?.status === 429 ? modelRetryPolicy.rate_limit : modelRetryPolicy
  if (error?.type !== 'api_error' || error.retryable !== true
    || attempt > policy.max_retries) return undefined
  // Stable jitter makes a replay of this recorded failure propose the same wait.
  const jitter = [...received.id].reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0) % 501
  // Rate limits commonly outlive a transport interruption. A provider's explicit
  // wait remains authoritative; the fallback never changes the selected model.
  const initial = error.status === null ? modelRetryPolicy.connection.initial_delay_ms : policy.initial_delay_ms
  const backoff = initial * 2 ** (attempt - 1)
  const delay = error.retry_after_ms ?? Math.min(backoff,
    error.status === 429 ? modelRetryPolicy.rate_limit.max_delay_ms : Infinity) + jitter
  if (!Number.isSafeInteger(delay) || delay < 0 || delay > 2147483647) return undefined
  return { attempt, delay_ms: delay }
}
