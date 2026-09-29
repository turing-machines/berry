import {apiError} from '../models/retry.ts'
import {isObject} from '../../utils/object.ts'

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
