import {decodeUtf8, utf8Length} from '../../utils/utf8.ts'
import {address, encode, immutable, type Json} from '../memory/value.ts'
import {ModelConstraintError} from '../models/constraints.ts'

export const jsonBytes = (value: Json): number => utf8Length(encode(value))

// A preview is a derived view, never a substitute for accepted input. Its digest
// identifies the source value; it does not grant a read or claim content storage.
export function boundedProjection(base: Readonly<Record<string, Json>>, sources: Readonly<Record<string, Json>>, maximum: number): Json {
  const records = Object.entries(sources).map(([name, value]) => {
    const text = encode(value)
    return {name, text, view: {digest: address(value), bytes: jsonBytes(value), complete: false, text: ''}}
  })
  const views = Object.fromEntries(records.map(record => [record.name, record.view]))
  const result = {...base, evidence: views}
  const initial = jsonBytes(result)
  if (initial > maximum) throw new ModelConstraintError({error: {type: 'context_projection_exceeded',
    input_bytes: initial, max_input_bytes: maximum,
    message: 'Configuration metadata exceeds its projection allowance. Use a larger host allowance or a narrower permitted catalog.'}})
  for (const [index, record] of records.entries()) {
    const allowance = Math.floor((maximum - jsonBytes(result)) / (records.length - index))
    const before = jsonBytes(record.view)
    let low = 0, high = record.text.length
    while (low < high) {
      const end = Math.ceil((low + high) / 2)
      const text = prefix(record.text, end)
      const view = {...record.view, text, complete: text.length === record.text.length}
      if (jsonBytes(view) - before <= allowance) low = end
      else high = end - 1
    }
    record.view.text = prefix(record.text, low)
    record.view.complete = record.view.text.length === record.text.length
  }
  return immutable(result)
}

function prefix(text: string, end: number): string {
  const last = text.charCodeAt(end - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end)
}

export function contextPage(value: Json, offset: number, limit: number, options: Readonly<{text?: boolean; maximum?: number}> = {}) {
  const plain = options.text === true && typeof value === 'string'
  const bytes = new TextEncoder().encode(plain ? value : encode(value))
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length
    || offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80
    || !Number.isSafeInteger(limit) || limit < 4 || limit > (options.maximum ?? 4096)) throw new Error('Invalid context page bounds')
  let end = Math.min(bytes.length, offset + limit)
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
  return {digest: address(value), encoding: plain ? 'utf8' : 'json-utf8', bytes: bytes.length, offset,
    next: end === bytes.length ? null : end, text: decodeUtf8(bytes.subarray(offset, end))}
}
