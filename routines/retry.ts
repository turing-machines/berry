import type { Outcome } from '../machine/control/call.ts'
import type { APIError, Retry } from '../machine/models/error.ts'

export const modelRetryPolicy = Object.freeze({ max_retries: 3, initial_delay_ms: 1000 })
export const generationFeedbackPolicy = Object.freeze({ max_retries: 2 })

export function modelRetry(received: Readonly<{ id: string; outcome: Outcome }>, previous?: Retry): Retry | undefined {
  const { outcome } = received, error = (outcome.content as APIError | null)?.error
  const attempt = (previous?.attempt ?? 0) + 1
  if (outcome.status !== 'failed' || error?.type !== 'api_error' || error.retryable !== true
    || attempt > modelRetryPolicy.max_retries) return undefined
  // Stable jitter makes a replay of this recorded failure propose the same wait.
  const jitter = [...received.id].reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0) % 501
  const delay = error.retry_after_ms ?? modelRetryPolicy.initial_delay_ms * 2 ** (attempt - 1) + jitter
  if (!Number.isSafeInteger(delay) || delay < 0 || delay > 2147483647) return undefined
  return { attempt, delay_ms: delay }
}
