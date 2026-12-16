import {decodeUtf8, utf8End} from '../../utils/utf8.ts'
import type {Outcome} from '../control/outcome.ts'
import {encode, valuePageBytes, type Value} from '../memory/value.ts'
import type {ContextQuery} from './read.ts'
import type {ToolOutcomePage} from '../control/executor.ts'
import {describeMedia, type ObservedOutcome} from '../models/tool-result.ts'

function contextBytes(value: Value): Buffer {
  return Buffer.from(typeof value === 'string' ? value : encode(value))
}

function readPage(bytes: Buffer, offset: number, limit: number) {
  if (offset > bytes.length) throw new Error('Context page offset exceeds ' + bytes.length + ' bytes')
  offset = utf8End(bytes, offset)
  const end = utf8End(bytes, offset + limit)
  return {text: decodeUtf8(bytes.subarray(offset, end)), bytes: bytes.length, next: end === bytes.length ? null : end}
}

// Current context and retained values share these exact continuation offsets.
export function contextPage(value: Value, {offset = 0, limit = valuePageBytes}: Readonly<{offset?: number; limit?: number}>) {
  return readPage(contextBytes(value), offset, limit)
}

// The executor selects visible receipts and its public context. A query has the
// same meaning and result shape in every routine language.
export function observeContext(input: Value, request: Value, outcome: (id: string) => Outcome | null,
  list: (name: string, before?: string) => ToolOutcomePage, current?: () => Value): Value {
  const query = request as ContextQuery
  if ('binding' in query) {
    const page = list(query.binding, query.before)
    return {items: page.items.map(({call, status, input}) => {
      const preview = contextPage(input, {limit: 512})
      return {call, status, arguments: preview.text, ...(preview.next !== null && {partial: true})}
    }), next: page.next}
  }
  if (query.call) {
    const result = outcome(query.call)
    if (!result) return {call: query.call, status: 'pending'}
    return {call: query.call, status: result.status, ...contextPage(result.value, query)}
  }
  return contextPage(!query.input && current ? current() : input, query)
}

// Keep both ends of a large receipt: verbose output often precedes the final
// observation. The omitted interval can be read from the original call.
export function projectResult(id: string, outcome: Outcome, limit: number, source: 'tool' | 'page' | 'preview' = 'tool'): ObservedOutcome {
  if (source === 'tool' && outcome.status === 'completed') {
    const description = describeMedia(outcome.value)
    if (description !== outcome.value && contextBytes(description).length <= limit) return outcome
  }
  const bytes = contextBytes(outcome.value)
  if (bytes.length <= limit) return outcome
  if (source === 'page') {
    // JSON escaping can expand a requested byte window. Shorten the window
    // while keeping its original source coordinates and at least one code point.
    const page = outcome.value as ReturnType<typeof readPage>
    if (typeof page.text !== 'string') return outcome
    const text = Buffer.from(page.text)
    const start = (page.next ?? page.bytes) - text.length
    let end = text.length, size = bytes.length
    while (end > 4) {
      end = utf8End(text, Math.max(4, Math.floor(end * limit / size)))
      const value = {...page, text: decodeUtf8(text.subarray(0, end)), next: start + end}
      size = Buffer.byteLength(encode(value))
      if (end <= 4 || size <= limit) return {...outcome, value}
    }
    return outcome
  }
  const build = (budget: number) => {
    const head = readPage(bytes, 0, Math.max(4, Math.ceil(budget / 2)))
    let offset = Math.max(head.next ?? bytes.length, bytes.length - Math.floor(budget / 2))
    while (offset < bytes.length && utf8End(bytes, offset) !== offset) offset++
    return {call: id, bytes: bytes.length, preview: head.text, next: head.next,
      ...(offset < bytes.length && {tail: {offset, text: decodeUtf8(bytes.subarray(offset))}})}
  }
  let budget = limit
  let value = build(budget)
  // Account for JSON escaping and wrapper metadata so the serialized receipt
  // respects `limit` whenever `limit` can accommodate the wrapper itself.
  while (budget > 32) {
    const actual = Buffer.byteLength(encode(value))
    if (actual <= limit) break
    const next = Math.max(32, Math.floor(budget * (limit / actual) * 0.9))
    budget = next < budget ? next : Math.floor(budget / 2)
    value = build(budget)
  }
  return {status: outcome.status, partial: true, value}
}
