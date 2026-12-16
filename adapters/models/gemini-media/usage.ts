import type {Value} from '../../../runtime/memory/value.ts'
import {isObject} from '../../../utils/object.ts'
import type {MediaKind} from './catalog.ts'

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

// Only a complete original modality breakdown can price a token. Missing
// measurements leave the reserve unsettled, including a thought-only response.
export function mediaUsage(kind: MediaKind, response: Record<string, unknown>, delivered: boolean): Value {
  if (kind === 'music') return delivered ? {songs: 1} : null
  const image = kind === 'image', usage = image ? response.usageMetadata : response.usage
  if (!isObject(usage)) return null
  const input = image ? usage.promptTokenCount : usage.total_input_tokens
  const output = image ? usage.candidatesTokenCount : usage.total_output_tokens
  const total = image ? usage.totalTokenCount : usage.total_tokens
  const thinking = (image ? usage.thoughtsTokenCount : usage.total_thought_tokens) ?? 0
  const parts = image ? usage.candidatesTokensDetails : usage.output_tokens_by_modality
  if (!count(input) || !count(output) || !count(thinking) || !count(total) || total !== input + output + thinking || !Array.isArray(parts)
    || (usage.toolUsePromptTokenCount ?? usage.total_tool_use_tokens ?? 0) !== 0 || (usage.cachedContentTokenCount ?? usage.total_cached_tokens ?? 0) !== 0) return null
  let media = 0, sum = 0
  for (const part of parts) {
    if (!isObject(part)) return null
    const n = image ? part.tokenCount : part.tokens
    if (!count(n)) return null
    if (part.modality === (image ? 'IMAGE' : 'video')) media += n
    else if (part.modality !== (image ? 'TEXT' : 'text')) return null
    sum += n
  }
  return sum === output ? {prompt_tokens: input, completion_tokens: output + thinking,
    completion_tokens_details: {[image ? 'image_tokens' : 'video_tokens']: media}} : null
}
