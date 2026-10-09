import type {RetryRequest} from './tool.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

export const resourceRetryPolicy = Object.freeze({max_retries: 3, initial_delay_ms: 1000,
  connection: Object.freeze({initial_delay_ms: 5000}),
  rate_limit: Object.freeze({max_retries: 5, initial_delay_ms: 15000, max_delay_ms: 60000})})

export function retryDelay(id: string, request: RetryRequest, attempt: number): number | undefined {
  if (!isObject(request) || !hasKeys(request, ['kind'], ['after_ms', 'mode'])
    || !['transient', 'rate_limit', 'connection'].includes(request.kind)
    || request.mode !== undefined && request.mode !== 'recover'
    || request.after_ms !== undefined && (!Number.isSafeInteger(request.after_ms) || request.after_ms < 0 || request.after_ms > 2147483647))
    throw new Error('Invalid resource retry observation')
  const policy = request.kind === 'rate_limit' ? resourceRetryPolicy.rate_limit : resourceRetryPolicy
  if (attempt > policy.max_retries) return undefined
  const jitter = [...id].reduce((n, char) => (n * 31 + char.charCodeAt(0)) >>> 0, 0) % 501
  const initial = request.kind === 'connection' ? resourceRetryPolicy.connection.initial_delay_ms : policy.initial_delay_ms
  return request.after_ms ?? Math.min(initial * 2 ** (attempt - 1),
    request.kind === 'rate_limit' ? resourceRetryPolicy.rate_limit.max_delay_ms : Infinity) + jitter
}
