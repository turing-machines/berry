import {immutable} from '../memory/value.ts'
import type {Context, ContextSelection} from './context.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

export type ContextPolicy = Readonly<{version: string; select: (context: Context) => ContextSelection}>
export type CompactionPolicy = Readonly<{
  input_fraction: number
  // An absolute cap on the selected input in tokens. A model with a very long
  // context would otherwise carry hundreds of thousands of tokens into every
  // decision of a long task; each turn then costs more and answers slower.
  max_input_tokens?: number
  keep_turns: number
  max_output_tokens: number
  instructions: string
  max_attempts: number
}>
export type ContextManagement = Readonly<{
  compaction: CompactionPolicy
  configuration: Readonly<{max_bytes: number}>
}>

// Policy is supplied by composition. The mechanism validates its bounds but
// does not own semantic instructions or make unrecorded model requests.
export function contextManagement(value: ContextManagement): ContextManagement {
  const policy = immutable(value)
  if (!isObject(policy) || !hasKeys(policy, ['compaction', 'configuration']) || !isObject(policy.compaction)
    || !hasKeys(policy.compaction, ['input_fraction', 'keep_turns', 'max_output_tokens', 'instructions', 'max_attempts'], ['max_input_tokens'])
    || !isObject(policy.configuration) || !hasKeys(policy.configuration, ['max_bytes'])) throw new Error('Invalid context management policy')
  const c = policy.compaction
  if (typeof c.input_fraction !== 'number' || !(c.input_fraction > 0 && c.input_fraction < 1) || !Number.isSafeInteger(c.keep_turns) || c.keep_turns < 0
    || !Number.isSafeInteger(c.max_output_tokens) || c.max_output_tokens < 1
    || !Number.isSafeInteger(c.max_attempts) || c.max_attempts < 1 || typeof c.instructions !== 'string' || !c.instructions.trim()
    || c.max_input_tokens !== undefined && (!Number.isSafeInteger(c.max_input_tokens) || c.max_input_tokens < 1024)
    || !Number.isSafeInteger(policy.configuration.max_bytes) || policy.configuration.max_bytes < 256) {
    throw new Error('Invalid context management policy')
  }
  return policy
}
