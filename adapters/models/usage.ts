import {isObject} from '../../utils/object.ts'
import type {Value} from '../../runtime/memory/value.ts'

// Classification reports input and output counters on its response. Preserve
// additional supplier units only when both required counters are complete.
export function reportedUsage(response: unknown): Readonly<Record<string, Value>> | undefined {
  const usage = isObject(response) ? response.usage : undefined
  return isObject(usage) && [usage.input_tokens, usage.output_tokens].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
    ? usage as Readonly<Record<string, Value>> : undefined
}

// Cached input is included in Chat Completions prompt_tokens and separate in
// Messages. Normalize once at the provider boundary; retain the wire receipt.
export function normalizeUsage(value: Value): Value {
  const tokens = reportedTokens(value)
  return tokens ? {...value as Record<string, Value>, tokens} : value
}

export function reportedTokens(value: unknown) {
  if (!isObject(value)) return undefined
  const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
  const sum = (values: unknown[]) => {
    const parts = values.map(count)
    if (parts.includes(null)) return null
    return count((parts as number[]).reduce((sum, part) => sum + part, 0))
  }
  return {
    input_tokens: 'prompt_tokens' in value ? count(value.prompt_tokens)
      : sum([value.input_tokens, value.cache_creation_input_tokens === undefined ? 0 : value.cache_creation_input_tokens,
        value.cache_read_input_tokens === undefined ? 0 : value.cache_read_input_tokens]),
    output_tokens: count('completion_tokens' in value ? value.completion_tokens : value.output_tokens),
    reasoning_tokens: isObject(value.completion_tokens_details) ? count(value.completion_tokens_details.reasoning_tokens) : null,
  }
}
