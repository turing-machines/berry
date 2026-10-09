import type {ToolResult} from '../control/tool.ts'

// Sanitized API evidence, distinct from generated content or a Tool exception.
export type APIError = Readonly<{ error: Readonly<{
  type: 'api_error'; message: string; status: number | null; retryable: boolean; retry_after_ms: number | null
}> }>

// Attempt counts provider failures; recovery before a provider failure is zero.
export type Retry = Readonly<{ attempt: number; delay_ms: number }>

// The local owner was lost before it accepted an inference result. This says
// nothing about remote completion or billing; it is not an HTTP/API failure.
export type InterruptedInference = Readonly<{error: Readonly<{
  type: 'interrupted_inference'; message: string
}>}>

// Finite model resources classify inference failures; Control supplies the
// shared attempt allowance, original-request retention and wait. Sessions do
// not use this projection and cannot be reopened by this rule.
export function retryableModelResult(result: ToolResult): ToolResult {
  if (!result.isError || result.retry) return result
  const error = (result.content as APIError | InterruptedInference | null)?.error
  if (error?.type === 'interrupted_inference') return {...result, retry: {kind: 'transient', after_ms: 0}}
  if (error?.type !== 'api_error' || error.retryable !== true) return result
  return {...result, retry: {kind: error.status === 429 ? 'rate_limit' : error.status === null ? 'connection' : 'transient',
    ...(error.retry_after_ms === null ? {} : {after_ms: error.retry_after_ms})}}
}
