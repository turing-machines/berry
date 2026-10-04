import OpenAI from 'openai'
import {apiError} from '../../adapters/models/retry.ts'
import {isTransientTransport, transportError} from '../../adapters/models/transport.ts'
import {isObject} from '../../utils/object.ts'
import type {APIError} from '../../machine/models/error.ts'
import {StreamTimeoutError} from './timeout.ts'

// The SDK throws APIError for both HTTP failures and error events inside a
// successful HTTP stream. Classify before sanitizing: APIError.name is "Error"
// and its SSE status lives in error.code, not the HTTP response status.
export function generationError(error: unknown, now: number): APIError | undefined {
  if (error instanceof StreamTimeoutError) {
    const result = apiError('OpenRouter', undefined, undefined, now)
    return {error: {...result.error, message: error.message}}
  }
  if (error instanceof OpenAI.APIConnectionError) return apiError('OpenRouter', undefined, undefined, now)
  if (error instanceof OpenAI.APIError) {
    return error.status === undefined ? responseError(error.error, error.headers, now)
      : requestError('OpenRouter', error.status, error.error, error.headers, now)
  }
  return isTransientTransport(transportError(error)) ? apiError('OpenRouter', undefined, undefined, now) : undefined
}

// Error envelopes have the same meaning in JSON responses and SSE events.
// Preserve the API code without claiming it was the transport's HTTP status.
export function responseError(body: unknown, headers?: Headers, now?: number): APIError | undefined {
  if (!isObject(body)) return undefined
  const code = body.code
  const status = typeof code === 'number' ? code : typeof code === 'string' && /^\d{3}$/.test(code) ? Number(code) : undefined
  if (status !== undefined && Number.isInteger(status) && status >= 400 && status <= 599) {
    const result = requestError('OpenRouter', status, body, headers, now)
    return {error: {...result.error, message: result.error.message.replace('request failed with HTTP', 'reported API code')}}
  }
  if (code === 'server_error') {
    const result = apiError('OpenRouter', undefined, headers, now)
    return {error: {...result.error, message: 'OpenRouter reported server_error'}}
  }
  return undefined
}

// Only recognized protocol diagnostics cross the boundary. Provider bodies can
// echo credentials, user input and private model output; never retain them here.
export function requestError(provider: string, status: number, body: unknown, headers?: Headers, now?: number) {
  const result = apiError(provider, status, headers, now)
  const diagnostic = (value: unknown, depth = 0): string | undefined => {
    if (depth > 4) return undefined
    if (typeof value === 'string' && value.length <= 16384) {
      try { return diagnostic(JSON.parse(value), depth + 1) } catch { return undefined }
    }
    if (!isObject(value)) return undefined
    if (value.code === 'invalid_json_schema' || isObject(value.metadata) && value.metadata.provider_error_code === 'invalid_json_schema')
      return 'The provider rejected the response schema: its strict structured-output profile does not support this schema. Repeating the unchanged request will not repair it.'
    if (value.message === 'Assistant tool call function.arguments must be valid JSON.')
      return 'The provider rejected malformed JSON in a previous assistant tool call.'
    if (value.message === 'Request could not be processed')
      return 'The serving provider rejected this request without a more specific diagnostic.'
    return diagnostic(value.error, depth + 1)
      ?? (isObject(value.metadata) ? diagnostic(value.metadata.raw, depth + 1) : undefined)
  }
  const reason = diagnostic(body)
  return reason ? {error: {...result.error, message: `${result.error.message}: ${reason}`}} : result
}
