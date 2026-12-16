import {executionFrames} from '../control/session/checkpoint.ts'
import {readCallRecord, savedCallOutcome} from '../control/call/record.ts'
import {projectEventField, projectModelRequest} from '../control/call/events.ts'
import type {ReadableHistory} from '../history/history.ts'
import type {Journal, StoredEventRow} from '../history/store.ts'
import {executionAddress, primaryCallId} from '../control/call/id.ts'
import {ObservationRefused} from '../control/observation-refused.ts'
import {encodeCursor, decodePosition, type HistoryQuery, type HistoryPage, type RetainedHistory} from '../control/history-page.ts'
import {historyValueFields, primaryPort, type ContentQuery, type HistoryEntry} from '../control/history-entry.ts'
import {HistoryExpired} from '../history/history-expired.ts'
import {CapacityExhausted} from '../history/store.ts'
import {Content} from '../memory/content.ts'
import {isReference} from '../memory/reference.ts'
import type {FileReader} from '../memory/file.ts'
import {jsonBytes, type Value} from '../memory/value.ts'
import {isObject} from '../../utils/object.ts'
import type {GenerationInput} from '../models/generation.ts'
import {collectDehydratedDeps, hydrateGenerationInput} from '../models/turn-refs.ts'

export function readHistory(source: RetainedHistory, query: HistoryQuery, signal: AbortSignal): Promise<HistoryPage>
export function readHistory(source: RetainedHistory, query: ContentQuery, signal: AbortSignal): Promise<Value>
export function readHistory(source: RetainedHistory, query: ContentQuery, signal: AbortSignal, authorize: () => void): Promise<FileReader>
export async function readHistory(source: RetainedHistory, request: HistoryQuery | ContentQuery, signal: AbortSignal, authorize?: () => void): Promise<HistoryPage | Value | FileReader> {
  try {return await readPage(source, request, signal, authorize)}
  catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof ObservationRefused || cause instanceof HistoryExpired || cause instanceof CapacityExhausted) throw cause
    throw new ObservationRefused('The retained source could not be read', 'HISTORY_UNAVAILABLE', {cause})
  }
}

async function hydrateModelRequest(
  history: ReadableHistory,
  journal: Journal,
  inputRef: string,
  event: StoredEventRow,
  signal: AbortSignal,
  held?: Map<string, Content>,
): Promise<Readonly<Record<string, Value>>> {
  const root = (await history.contentByRef(journal, [inputRef], signal)).get(inputRef)!
  const blobRefs = new Set<string>(), callIds = new Set<string>()
  collectDehydratedDeps(root.value, blobRefs, callIds)
  const source = executionAddress(event.call)?.session
  const frames = await executionFrames(history, journal, 'call', callIds, signal,
    source && source !== journal.id && event.ceiling ? {source, revision: event.ceiling} : undefined)
  const records = new Map<string, ReturnType<typeof readCallRecord>>()
  for (const [id, {frame}] of frames) {
    const record = readCallRecord(frame.id, frame.content, history.limits.valueBytes)
    records.set(id, record)
    if (record.outcome) blobRefs.add(record.outcome.value)
  }
  const blobs = await history.contentByRef(journal, blobRefs, signal)
  const outcomes = new Map([...records].map(([id, record]) => [id, savedCallOutcome(record.outcome, blobs)]))
  const hydrated = hydrateGenerationInput(root.value, ref => blobs.get(ref), id => outcomes.get(id) ?? null) as GenerationInput
  const result = projectModelRequest(hydrated)
  const retain = (content: Content) => {held?.set(content.ref, content); return content.ref}
  for (const key of historyValueFields) {
    if (Object.hasOwn(result, key)) result[key] = projectEventField(new Content(result[key], history.limits.valueBytes), retain)
  }
  return result
}

async function readPage(
  {history, checkpoint, publishedHistoryOnly}: RetainedHistory,
  request: HistoryQuery | ContentQuery,
  signal: AbortSignal,
  authorize?: () => void,
): Promise<HistoryPage | Value | FileReader> {
  const selected = 'ref' in request ? request : undefined
  const query: HistoryQuery = selected ? {sessionId: selected.sessionId, from: selected.position, limit: 1} : request as HistoryQuery
  const journal: Journal = {kind: 'session', id: query.sessionId}, limit = query.limit ?? 25
  const snapshot = checkpoint ?? await history.checkpoint(journal, 1, [{entity: 'session', id: query.sessionId}], signal)
  if (!snapshot.revision) throw new ObservationRefused('Retained session history is unavailable')
  if (query.afterRevision !== undefined && query.afterRevision >= snapshot.revision) {
    if (query.afterRevision !== snapshot.revision) throw new ObservationRefused('History revision is unavailable', 'INVALID_POSITION')
    return {session: query.sessionId, revision: snapshot.revision, entries: [], next: null}
  }
  const {eventId, boundary, descending} = decodePosition(query, snapshot.revision)
  const publishedOnly = Boolean(query.published || (publishedHistoryOnly && !authorize))
  const kinds = !selected && query.types?.length ? query.types : undefined
  const primaryPortsOnly = !selected && query.primaryPortsOnly === true

  // Exact single-event seek for content/file reads, or bounded range scan for pages.
  const pageResult = await history.events(journal, {
    ...(selected && eventId !== undefined ? {atEvent: eventId}
      : query.from !== undefined && eventId !== undefined ? {afterEvent: descending ? eventId + 1 : eventId - 1}
      : eventId !== undefined ? {afterEvent: eventId}
      : {}),
    ...(!publishedHistoryOnly && (selected || query.ancestors) && {ancestors: true as const}),
    ...(query.afterRevision !== undefined && {afterRevision: query.afterRevision}),
    throughRevision: boundary,
    descending,
    limit: selected ? 1 : Math.min(limit, history.limits.entries),
    ...(kinds && {kinds}),
    ...(primaryPortsOnly && {primaryPortsOnly: true as const}),
    ...(publishedOnly && {publishedOnly: true as const}),
  }, signal)

  if (query.from !== undefined && !kinds && (!pageResult.events.length || pageResult.events[0]!.eventId !== eventId)) {
    throw new ObservationRefused(publishedOnly ? 'Position is outside the published thread history' : 'Retained history entry is unavailable at this position', 'INVALID_POSITION')
  }

  const primary = primaryCallId(query.sessionId)
  const maxBytes = Math.min(history.limits.valueBytes, 512 * 1024)
  const entries: HistoryEntry[] = []
  let bytes = 0

  for (const row of pageResult.events) {
    signal.throwIfAborted()
    const pos = encodeCursor(query.sessionId, row.eventId, row.revision)
    if (selected && authorize) {
      if (publishedHistoryOnly && (!primaryPort({call: row.call, type: row.kind}, primary) || selected.position !== pos)) {
        throw new ObservationRefused('This file was not sent through the session ports', 'AUTHORITY')
      }
      if (!row.files?.includes(selected.ref)) {
        throw new ObservationRefused('File was not supplied at this history position', 'CONTENT_UNAVAILABLE')
      }
      return history.file(journal, selected.ref, authorize, signal)
    }
    const held = selected ? new Map<string, Content>() : undefined
    const body = row.body as Readonly<Record<string, Value>>
    const visible = row.kind === 'model.request'
      ? await hydrateModelRequest(history, journal, body.inputRef as string, row, signal, held) : body
    if (selected) {
      // Check both freshly externalized fields (e.g. hydrated model.request) and stored $ref fields.
      const direct = held?.get(selected.ref)
      if (direct) return direct.value
      const allowedRefs = new Set<string>()
      for (const key of historyValueFields) {
        const v = visible[key]
        if (isReference(v)) allowedRefs.add(v.$ref)
      }
      if (isObject(visible.outcome) && isReference(visible.outcome.value)) allowedRefs.add(visible.outcome.value.$ref)
      if (!allowedRefs.has(selected.ref)) {
        throw new ObservationRefused(publishedOnly ? 'This value was not published at the selected position' : 'Content was not published at this history position',
          publishedOnly ? 'AUTHORITY' : 'CONTENT_UNAVAILABLE')
      }
      return (await history.contentByRef(journal, [selected.ref], signal)).get(selected.ref)!.value
    }
    const entry = {
      ...visible,
      type: row.kind,
      position: pos,
      call: row.call,
      thread: row.thread,
      ...(row.parent !== null && {parent: row.parent}),
    } as HistoryEntry
    const size = jsonBytes(entry)
    if (bytes + size > maxBytes) {
      if (!entries.length) throw new ObservationRefused('Retained exchange exceeds the history response byte limit')
      return {session: query.sessionId, revision: boundary, entries, next: encodeCursor(query.sessionId, row.eventId + (descending ? 1 : -1), row.revision, boundary, descending)}
    }
    entries.push(entry)
    bytes += size
  }

  if (selected) throw new ObservationRefused('Content was not published at this history position', 'CONTENT_UNAVAILABLE')
  const lastRow: StoredEventRow | undefined = pageResult.events.at(-1)
  const next = pageResult.more && lastRow ? encodeCursor(query.sessionId, lastRow.eventId, lastRow.revision, boundary, descending) : null
  return {session: query.sessionId, revision: boundary, entries, next}
}
