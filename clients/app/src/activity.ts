import type { Observation } from '../../shared/api.ts'
import { isObject } from '../../../utils/object.ts'

// Observation lists calls in journal order, with parents before descendants.
// Parentage determines only the gutter; it must never reorder the feed.
export function activityRows(calls: Observation['calls']) {
  const depths = new Map<string, number>()
  return calls.map(call => {
    const parentDepth = call.parentCallId === null ? undefined : depths.get(call.parentCallId)
    const depth = parentDepth === undefined ? 0 : parentDepth + 1
    depths.set(call.id, depth)
    return {call, depth}
  })
}

export function activityWait(call: Observation['calls'][number], now: number): string | undefined {
  if (call.status === 'pending' && call.retry) {
    const seconds = Math.max(0, Math.ceil((call.retry.at - now) / 1000)), attempt = call.attempts?.length ?? 1
    const operation = call.retry.mode === 'recover' ? 'original operation observation' : 'resource request'
    return seconds > 0 ? `Retry ${attempt} · waiting ${seconds}s before ${operation}` : `Retry ${attempt} · waiting for ${operation} capacity`
  }
  const progress = call.progress?.content
  if (call.status !== 'running' || !isObject(progress) || progress.type !== 'retry'
    || typeof progress.resume_at !== 'number' || typeof progress.attempt !== 'number') return undefined
  const seconds = Math.max(0, Math.ceil((progress.resume_at - now) / 1000))
  return seconds > 0 ? `Retry ${progress.attempt} · waiting ${seconds}s before sending` : `Retry ${progress.attempt} · waiting for request to resume`
}

// Provider accounting replaces the live estimate. Parent routine calls do not
// duplicate a child's usage, and an absent counter never means zero tokens.
export function activityUsage(call: Observation['calls'][number], now: number) {
  const value = call.progress?.content
  const progress = isObject(value) && value.type === 'usage' ? value : undefined
  const number = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  const format = (value: unknown) => number(value)?.toLocaleString('en-US') ?? '—'
  const usage = call.usage ?? progress
  if (!usage) return undefined
  const estimated = !call.usage && progress?.estimated === true
  const tokens = `Input ${format(usage.input_tokens)} · Output ${estimated ? '≈' : ''}${format(usage.output_tokens)} tokens`
  const reasoning = call.usage?.reasoning_tokens
  const stage = progress?.phase === 'reasoning' ? 'Thinking' : progress?.phase === 'tool_calls' ? 'Writing tool arguments' : 'Generating'
  const at = number(progress?.at)
  return {
    tokens: tokens + (reasoning == null ? '' : ` · Reasoning ${format(reasoning)}`),
    detail: call.status === 'running' && progress
      ? `${stage} · ${format(progress.received_chars)} characters received${at === undefined ? '' : ` · ${Math.max(0, Math.floor((now - at) / 1000))}s since update`}`
      : estimated ? 'Partial estimate; final usage unavailable' : undefined,
  }
}

// A checkpoint names where bounded work stopped and keeps the exact input for
// its continuation; the input itself is evidence for Activity readers, not a
// headline. Other content is shown as recorded.
export function outcomeText(content: unknown): string {
  if (typeof content === 'string') return content
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const {reason, position} = content as {reason?: unknown; position?: unknown}
    if (typeof reason === 'string' && typeof position === 'string') return `${reason} at ${position}${'input' in content ? '; the input is retained for continuation' : ''}`
  }
  return JSON.stringify(content)
}
