import type {Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

// Retain protocol observations on unsuccessful streams without copying provider
// error bodies, prompts, generated text or unknown metadata extensions.
export function streamMetadata(value: Record<string, Json>): Record<string, Json> {
  const label = (value: unknown) => typeof value === 'string' && /^[\w .:/-]{1,256}$/.test(value) ? value : undefined
  const record = (value: unknown, strings: string[], numbers: string[], booleans: string[] = []) => {
    const out: Record<string, Json> = {}
    if (!isObject(value)) return out
    for (const key of strings) { const text = label(value[key]); if (text !== undefined) out[key] = text }
    for (const key of numbers) if (typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0) out[key] = value[key]
    for (const key of booleans) if (typeof value[key] === 'boolean') out[key] = value[key]
    return out
  }
  const result = record(value, ['id', 'model', 'provider'], [])
  const raw = value.openrouter_metadata
  if (isObject(raw)) {
    const routing = record(raw, ['strategy', 'region', 'requested'], ['attempt', 'generation_time'], ['is_byok'])
    if (isObject(raw.endpoints)) {
      routing.endpoints = {...record(raw.endpoints, [], ['total']),
        ...(Array.isArray(raw.endpoints.available) ? {available: raw.endpoints.available.slice(0, 64)
          .map(item => record(item, ['model', 'provider'], [], ['selected']))} : {})}
    }
    if (Array.isArray(raw.attempts)) routing.attempts = raw.attempts.slice(0, 64)
      .map(item => record(item, ['model', 'provider'], ['status']))
    result.routing = routing
  }
  return result
}
