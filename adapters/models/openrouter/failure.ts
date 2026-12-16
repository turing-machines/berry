import {APIConnectionTimeoutError, APIError} from 'openai'
import {isObject} from '../../../utils/object.ts'
import {logError, type Logger} from '../../../utils/log.ts'
import {providerRefusal, refused, streamRefusal} from '../provider-refusal.ts'
import type {ModelFunding} from '../funding.ts'
import {GenerationResponseError} from '../generation-response-error.ts'
import {outputLengthExceeded} from '../../../runtime/models/generation-result.ts'
import {openRouterAdmission} from './admission.ts'

const budgetGuidance = {
  in_flight_budget_exhausted: 'Other OpenRouter requests are holding the available budget. Wait for those charges to settle or reduce concurrent requests.',
  weight_exceeds_budget: 'This request exceeds the available OpenRouter budget. Reduce max_tokens or the input size, or add credits.',
  openrouter_credits: 'The available OpenRouter credits cannot cover this request. Lower max_tokens, shorten the input or add credits.',
  openrouter_key_limit: 'The OpenRouter API key reached its spending limit. Check the key limit and its reset date.',
  openrouter_workspace_budget: 'The OpenRouter workspace reached its spending limit. Check the workspace budget and its reset date.',
  openrouter_guardrail_budget: 'An OpenRouter guardrail spending limit was reached. Check the assigned guardrail budget and its reset date.',
}

// Only protocol categories can cross into History. The SDK's error.message
// and metadata.raw can contain prompts, keys or a supplier's private text.
const errorTypes = new Set(['context_length_exceeded', 'max_tokens_exceeded', 'token_limit_exceeded', 'string_too_long',
  'authentication', 'permission_denied', 'payment_required', 'rate_limit_exceeded', 'provider_overloaded', 'provider_unavailable',
  'invalid_request', 'invalid_prompt', 'not_found', 'precondition_failed', 'payload_too_large', 'unprocessable',
  'content_policy_violation', 'refusal', 'invalid_image', 'image_too_large', 'image_too_small', 'unsupported_image_format',
  'image_not_found', 'image_download_failed', 'server', 'timeout', 'unmapped'])

function openRouterErrorType(error: unknown): string | undefined {
  if (!(error instanceof APIError) || !isObject(error.error) || !isObject(error.error.metadata)) return
  const type = error.error.metadata.error_type
  if (typeof type === 'string' && errorTypes.has(type)) return type
}

function streamErrorCode(error: APIError): number | undefined {
  const code = isObject(error.error) ? error.error.code : undefined
  if ((typeof code === 'number' || typeof code === 'string') && /^[45]\d\d$/.test(String(code))) return Number(code)
}

// The SDK throws the top-level SSE envelope itself. A choice-level error
// and an error inside a successful JSON response carry the same wire facts.
export function responseError(value: unknown): APIError | undefined {
  if (!isObject(value)) return
  const choice = Array.isArray(value.choices) ? value.choices[0] : undefined
  const error = value.error ?? (isObject(choice) ? choice.error : undefined)
  if (error != null || isObject(choice) && choice.finish_reason === 'error')
    return new APIError(undefined, isObject(error) ? error : undefined, undefined, undefined)
}

// The HTTP status and an in-band error code have different authority. The
// caller owns reconciliation of any output delivered before an in-band error.
function decision(error: APIError, operation: string, status: number, buffered: boolean, type: string | undefined) {
  const detail = isObject(error.error) ? error.error : undefined
  const code = buffered ? {errorCode: String(status)} : {status}
  const admission = buffered ? openRouterAdmission(status, {error: detail})
    : (error as APIError & {admission?: ReturnType<typeof openRouterAdmission>}).admission
  if (admission?.source) {
    const {reason, uncharged} = admission
    return refused({...code, error: reason, message: budgetGuidance[reason], ...(uncharged && {billing: 'not_charged'})},
      error.headers, uncharged && reason === 'in_flight_budget_exhausted' ? 'header' : undefined)
  }
  const unavailable = admission?.reason === 'routing_unavailable'
  if (unavailable || buffered && [408, 500, 502, 503, 504].includes(status)) {
    const reason = unavailable ? 'No model provider is currently available for this request (HTTP ' + status + ')'
      : 'The model provider reported a temporary ' + operation + ' error (code ' + status + ')'
    return refused({...code, error: reason, message: reason + '. If this persists, check the provider’s availability or select another available model.'}, error.headers, unavailable ? 'capacity' : 'temporary')
  }
  const cause = type === 'max_tokens_exceeded' && [400, 413, 422].includes(status) ? outputLengthExceeded
    : status === 403 && (type === 'refusal' || type === 'content_policy_violation') ? 'generation_refused' : undefined
  if (cause) return refused({...code, error: cause, message: new GenerationResponseError(cause).message})
  return providerRefusal(status, detail, 'Provider refused ' + operation + ' request', error.headers, buffered)
}

export function openRouterRefusal(error: unknown, operation: string, log?: Logger, buffered = false) {
  if (!(error instanceof APIError)) return
  const code = buffered ? streamErrorCode(error) : error.status
  if (code === undefined) return
  const providerErrorType = openRouterErrorType(error)
  const refusal = decision(error, operation, code, buffered, providerErrorType)
  if (!refusal) return
  const failure = 'retryAt' in refusal ? refusal.failure : refusal.value
  log?.emit('warn', operation + (buffered ? '.stream.failed' : '.refused'), {outcome: 'failed',
    ...(buffered ? {errorCode: String(code)} : {statusCode: code}), reason: failure.error, errorType: providerErrorType})
  if (!providerErrorType) return refusal
  const value = {...failure, providerErrorType}
  return 'retryAt' in refusal ? {...refusal, failure: value} : {...refusal, value}
}

export function unresolved(error: unknown, operation: string, log?: Logger, context?: {phase: string; observed: boolean}) {
  const status = error instanceof APIError ? error.status : undefined
  const code = error instanceof APIError && status === undefined ? streamErrorCode(error) : undefined
  const providerErrorType = openRouterErrorType(error)
  log?.emit('warn', operation + '.unresolved', () => ({outcome: 'unknown', ...context, ...logError(error), statusCode: status, reason: providerErrorType, ...(code && {errorCode: String(code)})}))
  const detail = status ? ' (HTTP ' + status + ')' : code ? ' (code ' + code + ')' : ''
  return {status: 'unknown', value: {error: 'OpenRouter did not return a confirmed ' + operation + ' result' + detail + '. The request was not replayed.',
    ...(status !== undefined && {status}), ...(code !== undefined && {errorCode: String(code)}), ...(providerErrorType && {providerErrorType})}} as const
}

// A lost usage trailer leaves billing open, but the model's terminal choice
// already determines the result. Only unfinished inference needs replacement.
export function generationStreamFailure(error: unknown, phase: string, request: AbortSignal, ended: boolean, observed: boolean, attempt: number, log?: Logger) {
  if (ended && phase !== 'decode') {
    log?.emit('warn', 'generation.trailer.lost', () => ({phase, observed, ...logError(error)}))
    return
  }
  if (phase === 'connect' && error instanceof APIConnectionTimeoutError && !request.aborted)
    request = AbortSignal.abort('first_data_timeout')
  const refusal = !ended && (phase === 'receive' || phase === 'decode') && openRouterRefusal(error, 'generation', log, true)
  if (refusal) return refusal
  if (phase === 'decode') return unresolved(error, 'generation', log, {phase, observed})
  return streamRefusal('OpenRouter', error, phase, request, observed, attempt, log)
}

export function responseFailure(value: unknown, operation: string, log?: Logger) {
  const error = responseError(value)
  if (error) return openRouterRefusal(error, operation, log, true) ?? unresolved(error, operation, log)
}

export async function httpRefusal(error: unknown, operation: string, log?: Logger, receipt?: Awaited<ReturnType<ModelFunding>>) {
  const result = openRouterRefusal(error, operation, log)
  if (result && receipt) {
    const failure = 'retryAt' in result ? result.failure : result.value
    await receipt.settle(null, failure.billing)
  }
  return result
}
