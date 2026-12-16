import {nameSchema as session} from '../history/name.ts'
import type {Schema} from '../linking/contract.ts'
import type {Value} from '../memory/value.ts'
import {digestSchema, referenceSchema} from '../memory/reference.ts'
import {outcomeSchema} from './outcome.ts'
import {threadExposure} from './thread.ts'
import {pageLimit} from './session-page.ts'
import type {ReadableHistory} from '../history/history.ts'
import type {Checkpoint} from '../history/store.ts'
import {ObservationRefused} from './observation-refused.ts'
import type {FileReader} from '../memory/file.ts'
import type {ContentQuery, HistoryEntry} from './history-entry.ts'

export type HistoryQuery = HistoryPageOptions & Readonly<{sessionId: string}>
export type HistoryPageOptions = Readonly<{from?: string; cursor?: string; limit?: number; order?: 'desc'; ancestors?: true; published?: true; afterRevision?: number; types?: readonly HistoryEntryType[]; primaryPortsOnly?: true}>
export type HistoryPage = Readonly<{session: string; revision: number; entries: readonly HistoryEntry[]; next: string | null}>
// Reads granted to an observer of the public History projection.
export type HistorySource = Readonly<{
  readEntries(sessionId: string, page: HistoryPageOptions, signal: AbortSignal): Promise<HistoryPage>
  readValue(query: ContentQuery, signal: AbortSignal): Promise<Value>
}>
export type RetainedHistory = Readonly<{history: ReadableHistory; checkpoint?: Checkpoint | undefined; publishedHistoryOnly?: true | undefined}>
export type ReadHistory = {
  (source: RetainedHistory, query: HistoryQuery, signal: AbortSignal): Promise<HistoryPage>
  (source: RetainedHistory, query: ContentQuery, signal: AbortSignal): Promise<Value>
  (source: RetainedHistory, query: ContentQuery, signal: AbortSignal, authorize: () => void): Promise<FileReader>
}

const text = {type: 'string', minLength: 1, maxLength: 4096} as const
// A cursor encodes a JSON tuple in unpadded Base64URL. The session name
// can take six bytes per escaped byte. Four safe integers, JSON punctuation
// and the descending boundary's sign account for the rest.
const cursorBytes = 6 * session.maxLength + 4 * String(Number.MAX_SAFE_INTEGER).length + 9
export const encodeCursor = (session: string, eventId: number, rev: number, boundary?: number, descending = false) =>
  Buffer.from(JSON.stringify([session, eventId, rev, ...(boundary === undefined ? [] : [descending ? -boundary : boundary])])).toString('base64url')

export function decodePosition(query: HistoryQuery, head = Number.MAX_SAFE_INTEGER) {
  const token = query.cursor ?? query.from
  if (token === undefined) return {eventId: undefined, revision: 1, boundary: head, descending: !!query.order}
  const raw = Buffer.from(token, 'base64url')
  if (raw.toString('base64url') !== token) throw new ObservationRefused('Invalid history position', 'INVALID_POSITION')
  let p: unknown
  try {p = JSON.parse(raw.toString('utf8'))}
  catch {throw new ObservationRefused('Invalid history position', 'INVALID_POSITION')}
  const expectedLen = query.cursor ? 4 : 3
  if (!Array.isArray(p) || p.length !== expectedLen || p[0] !== query.sessionId
    || !Number.isSafeInteger(p[1]) || p[1] < 1
    || !Number.isSafeInteger(p[2]) || p[2] < 1
    || (query.cursor && (!Number.isSafeInteger(p[3]) || p[3] === 0 || (query.order && p[3] > 0)))) {
    throw new ObservationRefused('History position belongs to another source', 'INVALID_POSITION')
  }
  const eventId = p[1] as number
  const rev = p[2] as number
  const end = query.cursor ? (p[3] as number) : head
  const boundary = Math.abs(end)
  if (rev > boundary || boundary < 1 || boundary > head) throw new ObservationRefused('History position or captured revision is unavailable')
  return {eventId, revision: rev, boundary, descending: end < 0 || !!query.order}
}

export const historyPositionSchema = {type: 'string', minLength: 1, maxLength: Math.ceil(4 * cursorBytes / 3)} as const
export const contentQuerySchema: Schema = {type: 'object', required: ['sessionId', 'position', 'ref'], additionalProperties: false,
  properties: {sessionId: session, position: historyPositionSchema, ref: digestSchema}}
const observed = (schema: Schema): Schema => ({anyOf: [schema, referenceSchema]})
export const historyPageOptionsSchema = {type: 'object', additionalProperties: false,
  properties: {from: historyPositionSchema, cursor: historyPositionSchema, limit: pageLimit, order: {const: 'desc'}, ancestors: {const: true}},
  not: {required: ['from', 'cursor']}} as const satisfies Schema
export const historyQuerySchema = {...historyPageOptionsSchema, required: ['sessionId'],
  properties: {sessionId: session, ...historyPageOptionsSchema.properties}} as const satisfies Schema

const common = {position: historyPositionSchema, thread: text, call: text, parent: {type: ['string', 'null']}} as const
const entry = <T extends string>(type: T, fields: Record<string, Schema>, optional: Record<string, Schema> = {}) => ({type: 'object', additionalProperties: false,
  required: ['position', 'thread', 'call', 'type', ...Object.keys(fields)], properties: {...common, type: {const: type}, ...fields, ...optional}})

export const historyPageSchema = {type: 'object', additionalProperties: false, required: ['session', 'revision', 'entries', 'next'],
  properties: {session: text, revision: {type: 'integer', minimum: 1}, next: {anyOf: [historyPositionSchema, {type: 'null'}]},
    entries: {type: 'array', maxItems: pageLimit.maximum, items: {oneOf: [
      entry('message', {role: {enum: ['user', 'assistant']}, content: {}}),
      entry('model.request', {instructions: observed({type: 'string'}), input: {}, tools: observed({type: 'array'}),
        turns: observed({type: 'array'}), notifications: observed({type: 'array'})}, {epoch: {}, portable: {type: 'integer', minimum: 0}, stream: {type: 'boolean'},
        remainingCalls: {type: 'integer', minimum: 0}, remainingTimeMs: {type: 'integer', minimum: 0}}),
      entry('model.proposal', {proposals: observed({type: 'array'})}),
      entry('tool.call', {binding: text, input: {}}, {name: text, startedAt: {type: 'integer', minimum: 0}}),
      entry('call.input', {binding: text, input: {}}, {name: text, startedAt: {type: 'integer', minimum: 0}}),
      entry('tool.result', {outcome: outcomeSchema}, {binding: text, name: text, endedAt: {type: 'integer', minimum: 0}, durationMs: {type: 'integer', minimum: 0}}),
      entry('call.outcome', {outcome: outcomeSchema}, {binding: text, name: text, endedAt: {type: 'integer', minimum: 0}, durationMs: {type: 'integer', minimum: 0}}),
      entry('call.evidence', {outcome: outcomeSchema}), entry('io.input', {content: {}}), entry('io.output', {content: {}}),
      entry('thread.published', {expose: threadExposure, status: text}),
      entry('thread.finished', {status: outcomeSchema.properties.status}),
      entry('tool.started', {binding: text}),
      entry('tool.finished', {status: outcomeSchema.properties.status}),
    ]}}}} as const satisfies Schema

export const historyEntryTypes = historyPageSchema.properties.entries.items.oneOf.map(record => record.properties.type.const)
export type HistoryEntryType = typeof historyEntryTypes[number]
