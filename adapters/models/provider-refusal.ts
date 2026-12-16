import {isObject} from '../../utils/object.ts'
import {logError, type Logger} from '../../utils/log.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import type {Refusal} from '../../runtime/control/executor.ts'
import {requestBytesExceeded} from '../../runtime/models/generation-result.ts'
import {isTransientTransport} from '../http/transport-code.ts'
import {backoffDelay, retryAfter} from '../http/retry-after.ts'

type ProviderFailure = Readonly<{error: string; message: string; status?: number; errorCode?: string; billing?: 'not_charged'; providerErrorType?: string}>

// A refusal supplies one decision to Control. An explicit server delay is
// a lower bound, even when it exceeds the caller's deadline or clock range.
export function refused(failure: ProviderFailure, headers?: Headers, retry?: 'header' | 'capacity' | 'temporary' | {attempt: number}):
  (Omit<Outcome, 'value'> & {value: ProviderFailure}) | (Omit<Refusal, 'failure'> & {failure: ProviderFailure}) {
  if (retry) {
    const now = Date.now()
    const minimum = retryAfter(headers?.get('retry-after'), now) ?? (retry === 'header' ? null : retry === 'capacity' ? 5000 : 1000)
    if (minimum !== null) {
      const retryMode = retry === 'header' || retry === 'capacity' ? 'admission' : retry === 'temporary' ? retry : 'backoff'
      const delay = typeof retry === 'object' ? backoffDelay(retry.attempt, minimum) : retry === 'temporary' ? minimum : Math.max(1000, minimum)
      const retryAt = now + delay
      if (Number.isSafeInteger(retryAt)) return {retryAt, retryMode, reason: failure.message, failure}
    }
  }
  return {status: 'failed', value: failure}
}

// A gateway status alone cannot establish whether a supplier executed a
// request. The adapter supplies protocol-specific evidence of other refusals.
export function providerRefusal(status: number | undefined, detail: unknown, fallback: string, headers?: Headers, inBand = false) {
  if (status === undefined && (!inBand || detail === undefined)) return
  const error = isObject(detail) && isObject(detail.error) ? detail.error : detail
  const metadata = isObject(error) && isObject(error.metadata) ? error.metadata : undefined
  const codes = isObject(error) ? [error.code, error.error_type, error.type, metadata?.error_type] : []
  const message = isObject(error) && typeof error.message === 'string' ? error.message : ''
  const code = status === undefined ? {} : inBand ? {errorCode: String(status)} : {status}
  const label = (inBand ? 'Provider code ' : 'HTTP ') + status
  if (status === 502 || status === 503 || status === 504 || status === 529 || status === 500 && isObject(error)) {
    const overloaded = status === 503 && codes.includes('provider_overloaded') || status === 529 && codes.includes('overloaded_error')
    const reason = (overloaded ? 'The model provider is overloaded' : 'The model provider reported a temporary error') + ' (' + label + ')'
    return refused({...code, error: overloaded ? reason : 'provider_unavailable',
      message: reason + '. If this persists, check the provider’s availability or select another available model.'}, headers, overloaded && !inBand ? 'capacity' : 'temporary')
  }
  if (status !== undefined && ![400, 401, 402, 403, 404, 412, 413, 422, 429].includes(status)) return
  if (codes.includes('credit_balance_exhausted'))
    return refused({...code, error: 'credit_balance_exhausted', message: 'The provider account has run out of credits. Add credits or select another account to continue.'})
  if (status === 402 || codes.includes('payment_required') || status === 400 && /credit balance is too low/i.test(message))
    return refused({...code, error: 'payment_required', message: 'The model provider requires payment. Check billing for the provider account used by this runtime.'})
  if (codes.includes('insufficient_quota'))
    return refused({...code, error: 'insufficient_quota', message: 'The provider account has insufficient quota. Check the quota and reset date for its project and model.'})
  if ((status === undefined || [400, 413, 422].includes(status)) && (codes.includes('context_length_exceeded') || codes.includes('max_tokens_exceeded')
    || /maximum context length|prompt is too long|input token count exceeds|"error_type"\s*:\s*"max_tokens_exceeded"/i.test(message)))
    return refused({...code, error: 'context_length_exceeded', message: 'The request exceeds the model context window. Shorten the conversation or attached text, reduce the requested output, or select a model with a larger context window.'})
  if (status === 413) return refused({...code, ...requestBytesExceeded})
  if (status === 429) return refused({...code, error: 'rate_limit_exceeded', message: label
    + ' rate limit. Wait for capacity or reduce concurrent requests to this provider.'}, headers, inBand ? 'temporary' : 'capacity')
  if (status === undefined) {
    const reason = ['server_error', 'rate_limit_exceeded', 'service_unavailable', 'model_overloaded', 'timeout', 'slow_down', 'internal_server_error']
      .find(value => codes.includes(value)) ?? (codes.every(value => value == null || value === 'error') ? 'provider_unavailable' : undefined)
    if (reason) return refused({error: reason, message: 'The model provider reported a temporary error (' + reason + ')'}, headers, 'temporary')
  }
  const guidance = status === 401 || status === 403 ? 'Verify that the configured provider credential is valid and has access to this model.'
    : status === 404 ? 'Check the model identifier and its availability on the configured provider.'
    : 'Check the model, input format and options supported by the provider.'
  return refused({...code, error: status === undefined ? 'provider_failed' : fallback, message: fallback + '. ' + guidance})
}

export const streamIdleTimeoutMs = 180000

// Only unfinished inference is replaceable. SDKs can lose the socket code
// before any response arrives. Control owns the attempt bound and discards
// drafts, so a replacement never repeats the tools that produced its input.
export function streamRefusal(provider: string, error: unknown, phase: string, request: AbortSignal, observed: boolean, attempt: number, log?: Logger) {
  const status = isObject(error) ? error.status : undefined
  const diagnostic = logError(error)
  const {errorCode} = diagnostic
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500 && status !== 408) {
    log?.emit('warn', 'generation.refused', {...diagnostic, phase, observed, outcome: 'failed'})
    return refused({status, error: 'provider_failed', message: provider + ' rejected generation (HTTP ' + status + ')'})
  }
  let reason: string, message: string
  if (request.aborted) {
    reason = String(request.reason || 'idle_timeout')
    message = reason === 'idle_timeout'
      ? provider + ' stopped sending generation data before completion'
      : provider + ' did not send generation data before the timeout'
  } else if (phase === 'finish') {
    reason = 'incomplete_stream'
    message = provider + ' generation stream ended before the terminal response'
  } else {
    reason = 'transport_interrupted'
    message = provider + ' generation connection interrupted'
  }
  log?.emit('warn', 'generation.stream.failed', {...diagnostic, phase, observed, reason})
  const reconnect = reason === 'transport_interrupted' && isTransientTransport(error)
  return refused({error: reason, message: message + (errorCode ? ' (' + errorCode + ')' : ''), ...(errorCode && {errorCode})},
    isObject(error) && error.headers instanceof Headers ? error.headers : undefined, reconnect ? {attempt} : 'temporary')
}
