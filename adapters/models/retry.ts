import type { Clock } from '../../machine/control/clock.ts'
import type { APIError, Retry } from '../../machine/models/error.ts'
import type { Port } from '../../machine/ports/port.ts'

export function apiError(provider: string, status: number | undefined, headers?: Headers, now = Date.now()): APIError {
  const header = headers?.get('retry-after')
  const seconds = header !== null && header !== undefined && /^\d+(\.\d+)?$/.test(header.trim()) ? Number(header) : NaN
  const delay = Number.isFinite(seconds) ? seconds * 1000 : header ? Date.parse(header) - now : NaN
  return { error: { type: 'api_error', message: status === undefined ? `${provider} connection failed`
    : `${provider} request failed with HTTP ${status}`, status: status ?? null,
    retryable: !(Number.isFinite(delay) && delay > 2147483647)
      && (status === undefined || [408, 409, 429].includes(status) || status >= 500 && status <= 599),
    retry_after_ms: Number.isFinite(delay) && delay <= 2147483647 ? Math.max(0, Math.ceil(delay)) : null } }
}

export function readRetry(value: unknown): Retry | undefined {
  if (value === undefined) return undefined
  const retry = value as Retry
  if (!retry || Object.keys(retry).some(key => !['attempt', 'delay_ms'].includes(key))
    || !Number.isSafeInteger(retry.attempt) || retry.attempt < 0
    || !Number.isSafeInteger(retry.delay_ms) || retry.delay_ms < 0 || retry.delay_ms > 2147483647) throw new Error('Invalid model retry')
  return { attempt: retry.attempt, delay_ms: retry.delay_ms }
}

export async function waitForRetry(retry: unknown, clock: Clock, signal: AbortSignal, port?: Port): Promise<void> {
  const value = readRetry(retry)
  signal.throwIfAborted()
  if (value) {
    const at = clock.now()
    await port?.emit({id: 'retry/wait', kind: 'progress', content: {type: 'retry', at,
      attempt: value.attempt, resume_at: at + value.delay_ms}})
    await clock.wait(value.delay_ms, signal)
    signal.throwIfAborted()
    await port?.emit({id: 'retry/ready', kind: 'progress', content: {type: 'request', at: clock.now()}})
  }
  signal.throwIfAborted()
}
