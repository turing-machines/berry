import type { Observation } from './api.ts'
import { isObject } from '../../../utils/object.ts'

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
