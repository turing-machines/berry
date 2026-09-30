import { encode, type Json } from '../memory/value.ts'
import { exceededConstraints } from './constraints.ts'

// Planning estimate, not provider billing or an exact tokenizer. The catalog
// supplies capacity; this conservative text policy leaves half the usual
// four-byte estimate as headroom. Provider rejection remains authoritative.
export function inputLimit(value: Json, contextLength: number, outputTokens = 0, scope = 'request') {
  const bytes = new TextEncoder().encode(encode(value)).length
  const maximum = Math.max(0, contextLength - outputTokens) * 2
  const constraints = exceededConstraints([{name: 'context', scope, unit: 'utf8_bytes',
    value: bytes, maximum, estimated: true}])
  return constraints.length ? {error: {...contextError(contextLength, maximum, bytes).error, constraints}} : undefined
}

export function contextError(contextLength: number, maximum?: number, bytes?: number) {
  return {error: {
    type: 'context_length_exceeded', context_length: contextLength,
    ...(bytes === undefined ? {} : {input_bytes: bytes}),
    ...(maximum === undefined ? {} : {max_input_bytes: maximum, estimated: true}),
    message: 'The full model input exceeds the selected connection capacity. Preserve the original input and completed work; do not truncate evidence, repeat completed effects or retry this unchanged request.',
  }}
}
