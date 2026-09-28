import { isObject } from '../../utils/object.ts'

// A projection of reported accounting, never a tokenizer or a billing estimate.
// Chat Completions includes cached input in prompt_tokens; Messages reports
// uncached input, cache creation and cache reads as separate buckets.
export function tokenUsage(value: unknown) {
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
