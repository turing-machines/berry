import { isObject } from '../../utils/object.ts'
import type { Json } from '../../machine/memory/value.ts'

// A missing counter is unknown. Cached inputs are distinct Anthropic buckets,
// but are already included in OpenRouter prompt_tokens.
export function normalizeUsage(value: Json, required: readonly string[], optional: readonly string[] = []): Json {
  if (!isObject(value)) return value
  const usage = value as Record<string, Json>
  const parts = [...required.map(key => usage[key]), ...optional.map(key => usage[key] === undefined ? 0 : usage[key])]
  const total = parts.every(part => typeof part === 'number' && Number.isSafeInteger(part) && part >= 0)
    ? (parts as number[]).reduce((sum, part) => sum + part, 0) : NaN
  return { ...usage, total_tokens: Number.isSafeInteger(total) ? total : null }
}
