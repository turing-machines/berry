// OpenRouter's HTTP evidence is shared by direct calls and the Cloud ledger.
// A budget name explains a rejection even when an upstream attempt may have
// run. Only the original gateway envelope can also prove zero supplier cost.
export function openRouterAdmission(status: number, body: unknown, headers?: Headers) {
  if (!body || typeof body !== 'object' || !('error' in body)) return
  const error = body.error
  if (!error || typeof error !== 'object' || !('code' in error) || error.code !== status && error.code !== String(status)) return
  const fields = 'metadata' in error ? error.metadata : undefined
  if (fields != null && (typeof fields !== 'object' || Array.isArray(fields))) return
  const metadata = fields as Record<string, unknown> | null | undefined
  const message = 'message' in error && typeof error.message === 'string' ? error.message.trim() : ''
  const gateway = headers !== undefined && !headers.has('x-generation-id') && message.length > 0
    && Object.keys(body).every(key => key === 'error' || key === 'user_id')
    && Object.keys(error).every(key => key === 'code' || key === 'message' || key === 'metadata')
    && metadata?.provider_name === undefined && metadata?.provider_code === undefined && metadata?.raw === undefined
    && metadata?.previous_errors === undefined && metadata?.generation_id === undefined && metadata?.usage === undefined && metadata?.cost === undefined
  if (gateway && status === 400 && !metadata && /^Invalid file_id: [\w-]+$/.test(message))
    return {reason: 'invalid_file', source: undefined, uncharged: false} as const
  if (gateway && status === 503 && metadata?.error_type === undefined)
    return {reason: 'routing_unavailable', source: undefined, uncharged: false} as const
  const source = metadata?.limit_source
  if (status === 402 && source === 'openrouter_in_flight_budget' && metadata?.reason === 'in_flight_budget_exhausted')
    return {source, reason: metadata.reason, uncharged: gateway} as const
  if (status === 402 && source === 'openrouter_credits' && metadata?.reason === 'weight_exceeds_budget')
    return {source, reason: metadata.reason, uncharged: gateway} as const
  if (status === 402 && (source === 'openrouter_credits' || source === 'openrouter_key_limit'))
    return {source, reason: source, uncharged: false} as const
  if (status === 403 && (source === 'openrouter_workspace_budget' || source === 'openrouter_guardrail_budget' || source === 'openrouter_key_limit'))
    return {source, reason: source, uncharged: gateway} as const
}
