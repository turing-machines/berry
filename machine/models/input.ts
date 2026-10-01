import {address, encode, type Json} from '../memory/value.ts'
import { exceededConstraints } from './constraints.ts'

// Planning estimate, not provider billing or an exact tokenizer. The catalog
// supplies capacity; this conservative text policy leaves half the usual
// four-byte estimate as headroom. Provider rejection remains authoritative.
export const textInputPolicy = Object.freeze({unit: 'utf8_bytes', representation: 'prepared_json', estimated: true, bytes_per_token: 2})
export const textInputCapacity = (contextLength: number, outputTokens = 0) => Math.max(0, contextLength - outputTokens) * textInputPolicy.bytes_per_token
export function inputLimit(value: Json, contextLength: number, outputTokens = 0, scope = 'request') {
  const bytes = new TextEncoder().encode(encode(value)).length
  const maximum = textInputCapacity(contextLength, outputTokens)
  const constraints = exceededConstraints([{name: 'context', scope, unit: 'utf8_bytes',
    value: bytes, maximum, estimated: true}])
  return constraints.length ? {error: {...contextError(contextLength, maximum, bytes).error, constraints,
    attribution: {unit: 'utf8_bytes', representation: 'prepared_json', paths: largestFields(value),
      notice: 'JSON Pointer paths identify encoded fields. Container sizes include descendants; do not add overlapping entries. This is not token attribution.'}}} : undefined
}

function largestFields(value: Json) {
  const fields: {path: string; bytes: number}[] = []
  const size = (value: Json, path: string, depth: number): number => {
    let bytes: number
    if (value === null || typeof value !== 'object') bytes = new TextEncoder().encode(encode(value)).length
    else {
      const entries = Object.entries(value)
      bytes = 2 + Math.max(0, entries.length - 1)
      for (const [key, item] of entries) {
        if (!Array.isArray(value)) bytes += new TextEncoder().encode(encode(key)).length + 1
        bytes += size(item, `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`, depth + 1)
      }
    }
    if (depth > 0 && depth <= 8) {
      fields.push({path, bytes})
      fields.sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      if (fields.length > 16) fields.pop()
    }
    return bytes
  }
  size(value, '', 0)
  return fields.map(({path, bytes}) => path.length <= 256 ? {path, bytes}
    : {path_digest: address(path), path_preview: path.slice(0, 256).toWellFormed(), bytes})
}

export function contextError(contextLength: number, maximum?: number, bytes?: number) {
  return {error: {
    type: 'context_length_exceeded', context_length: contextLength,
    ...(bytes === undefined ? {} : {input_bytes: bytes}),
    ...(maximum === undefined ? {} : {max_input_bytes: maximum, estimated: true}),
    message: 'The full model input exceeds the selected connection capacity. Preserve the original input and completed work; do not truncate evidence, repeat completed effects or retry this unchanged request.',
  }}
}
