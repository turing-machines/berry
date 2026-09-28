import { encode, type Json } from '../memory/value.ts'

// Planning estimate, not provider billing or an exact tokenizer. The catalog
// supplies capacity; this conservative text policy leaves half the usual
// four-byte estimate as headroom. Provider rejection remains authoritative.
export function inputLimit(value: Json, contextLength: number, outputTokens = 0) {
  const bytes = new TextEncoder().encode(encode(value)).length
  const maximum = Math.max(0, contextLength - outputTokens) * 2
  return bytes <= maximum ? undefined : contextError(contextLength, maximum, bytes)
}

export function contextError(contextLength: number, maximum?: number, bytes?: number) {
  return {error: {
    type: 'context_length_exceeded', context_length: contextLength,
    ...(bytes === undefined ? {} : {input_bytes: bytes}),
    ...(maximum === undefined ? {} : {max_input_bytes: maximum, estimated: true}),
    message: 'Model context capacity exceeded. Select less context or divide the task; do not repeat the unchanged request.',
  }}
}
