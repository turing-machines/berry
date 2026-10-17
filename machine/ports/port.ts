import {utf8Length} from '../../utils/utf8.ts'
import { hasKeys, isObject } from '../../utils/object.ts'
import { append, encode, immutable, type Json } from '../memory/value.ts'

export type PortDefinition = Readonly<{
  input: boolean
  output: boolean
  limits: Readonly<{ messages: number; bytes: number; pending: number }>
}>
export const portFields = Object.freeze(['input', 'limits', 'output'])
export const portLimitFields = Object.freeze(['bytes', 'messages', 'pending'])
// Provenance is supplied by the admitting host, never inferred from content.
// It identifies an accepted sender call, a schedule occurrence or the endpoint
// that admitted outside content such as mail or a service's output, never a
// grant. A message without it is the person's: only a host that serves the
// person admits one, and refuses provenance its client supplies. A sender call
// that names a surface delivers what the person submitted through that
// interface: the act is the person's, its content the interface's. One that
// names a forwarded message delivers that message of the person, which the host
// found among what the person sent to the sender's thread, as they wrote it.
export type MessageSource = Readonly<{ execution: string; thread: string; call: string; surface?: string; forwarded?: string }>
  | Readonly<{schedule: string; at: number}> | Readonly<{endpoint: string}>
export type Message = Readonly<{ id: string; content: Json; source?: MessageSource; correlation?: string }>
export type Update = Readonly<{ kind: 'message' | 'progress'; content: Json }>
export type PortRecord = Readonly<{
  sequence: number
  id: string
  direction: 'input' | 'output'
  kind: Update['kind']
  content: string
  source?: MessageSource
  correlation?: string
}>
export type PortState = Readonly<{ records: readonly PortRecord[]; pending: readonly string[]; bytes: number }>

// A Tool receives only the port of its own call, not a machine-wide IO handle.
export interface Port {
  emit(message: Message & Update): Promise<number>
  emitBatch(messages: readonly (Message & Update)[]): Promise<readonly number[]>
  receive(): Promise<Message>
}

export function validatePort(definition: PortDefinition): void {
  if (!definition || !hasKeys(definition, portFields)
    || typeof definition.input !== 'boolean' || typeof definition.output !== 'boolean'
    || !(definition.input || definition.output) || !definition.limits
    || !hasKeys(definition.limits, portLimitFields)
    || Object.values(definition.limits).some(n => !Number.isSafeInteger(n) || n < 1)) throw new Error('Invalid port declaration')
}

export function validateMessage(message: unknown, output: true): asserts message is Message & Update
export function validateMessage(message: unknown, output: false): asserts message is Message
export function validateMessage(message: unknown, output: boolean): asserts message is Message | (Message & Update)
export function validateMessage(message: unknown, output: boolean): asserts message is Message {
  encode(message)
  const fields = output ? ['content', 'id', 'kind'] : ['content', 'id']
  if (!isObject(message) || !hasKeys(message, fields, ['source', 'correlation'])) {
    const missing = fields.filter(field => !isObject(message) || !Object.hasOwn(message, field))
    const extra = isObject(message) ? Object.keys(message).filter(field => !fields.includes(field)) : []
    throw new Error(`Invalid port message: expected exactly ${fields.join(', ')}; missing: ${missing.join(', ') || 'none'}; unexpected: ${extra.join(', ') || 'none'}. Put application data inside content; the connection selects the recipient.`)
  }
  if (typeof message.id !== 'string' || !message.id || message.id.length > 256) {
    throw new Error('Invalid port message: id must be a non-empty string of at most 256 characters')
  }
  if (output && message.kind !== 'message' && message.kind !== 'progress') {
    throw new Error('Invalid port message: kind must be message or progress')
  }
  validateProvenance(message)
}

function validateProvenance(value: Readonly<{source?: unknown; correlation?: unknown}>): void {
  if (value.source !== undefined && (!isObject(value.source) || ('schedule' in value.source
    ? !hasKeys(value.source, ['schedule', 'at']) || typeof value.source.schedule !== 'string' || !/^schedule:[a-f0-9]{64}$/.test(value.source.schedule)
      || !Number.isSafeInteger(value.source.at) || (value.source.at as number) < 0
    : 'endpoint' in value.source ? !hasKeys(value.source, ['endpoint']) || typeof value.source.endpoint !== 'string' || !value.source.endpoint || value.source.endpoint.length > 256
    : !hasKeys(value.source, ['execution', 'thread', 'call'], ['surface', 'forwarded'])
      || Object.values(value.source).some(item => typeof item !== 'string' || !item || item.length > 256)))) throw new Error('Invalid message source')
  if (value.correlation !== undefined && (typeof value.correlation !== 'string' || !value.correlation || value.correlation.length > 256)) throw new Error('Invalid message correlation')
}

export function messageProvenance(value: Pick<Message, 'source' | 'correlation'>) {
  return {...(value.source ? {source: value.source} : {}), ...(value.correlation !== undefined ? {correlation: value.correlation} : {})}
}

// Records extended from one another share an index of each identity's
// positions: every sequence at which some extension placed it, as a draft and a
// retried transaction may place it differently. An identity is in records
// exactly when it stands at one of its positions.
const indexes = new WeakMap<readonly PortRecord[], Map<string, number[]>>()
function indexed(records: readonly PortRecord[]): Map<string, number[]> {
  let index = indexes.get(records)
  if (!index) indexes.set(records, index = new Map(records.map(record => [`${record.direction}/${record.id}`, [record.sequence]])))
  return index
}

export function portRecord(state: PortState, direction: PortRecord['direction'], id: string): PortRecord | undefined {
  for (const sequence of indexed(state.records).get(`${direction}/${id}`) ?? []) {
    const record = state.records[sequence - 1]
    if (record?.direction === direction && record.id === id) return record
  }
  return undefined
}

// Replay owns the mutable records until Control seals the projection. Ordinary
// admissions never receive that ownership.
// The quota counts each record's canonical encoding with its content inline:
// the content's canonical size replaces the spelling of its reference.
export function appendMessage(state: PortState, definition: PortDefinition, record: PortRecord, contentBytes: number, replay = false): PortState {
  validatePort(definition)
  if (!record || !hasKeys(record, ['content', 'direction', 'id', 'kind', 'sequence'], ['source', 'correlation'])
    || !['input', 'output'].includes(record.direction) || !['message', 'progress'].includes(record.kind)
    || record.direction === 'input' && record.kind !== 'message' || !definition[record.direction]
    || typeof record.id !== 'string' || !record.id || record.id.length > 256 || typeof record.content !== 'string'
    || record.sequence !== state.records.length + 1 || portRecord(state, record.direction, record.id)) throw new Error('Invalid port record or sequence')
  validateProvenance(record)
  if (!Number.isSafeInteger(contentBytes) || contentBytes < 1) throw new Error('Invalid port content size')
  const bytes = state.bytes + utf8Length(encode(record)) - utf8Length(JSON.stringify(record.content)) + contentBytes
  if (state.records.length >= definition.limits.messages || bytes > definition.limits.bytes
    || record.direction === 'input' && state.pending.length >= definition.limits.pending) throw new Error('Port allowance exceeded')
  const index = indexed(state.records), key = `${record.direction}/${record.id}`, positions = index.get(key)
  if (!positions) index.set(key, [record.sequence])
  else if (!positions.includes(record.sequence)) positions.push(record.sequence)
  let records = state.records
  if (replay) (records as PortRecord[]).push(record)
  else indexes.set(records = append(records, record), index)
  const next = { records, bytes, pending: record.direction === 'input' ? [...state.pending, record.id] : state.pending }
  return replay ? next : immutable(next)
}

export function consumeMessages(state: PortState, ids: readonly string[], replay = false): PortState {
  if (!Array.isArray(ids) || ids.length > state.pending.length || ids.some((id, i) => id !== state.pending[i])) {
    throw new Error('Port input consumption must be an available prefix')
  }
  const next = { ...state, pending: state.pending.slice(ids.length) }
  return replay ? next : immutable(next)
}
