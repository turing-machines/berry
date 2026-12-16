import type {AttachmentEvent} from '../runtime/control/session/output.ts'
export type {PortObservation} from '../runtime/control/session/output.ts'
import type {SearchQuery, SearchResult} from '../runtime/control/history-search.ts'
import type {HistoryPage} from '../runtime/control/history-page.ts'
import type {Admission} from '../runtime/control/access.ts'
import type {SessionConfiguration, SessionConfigureRequest, SessionModelOption, SessionModelsView, SessionObservation} from '../runtime/control/session/session.ts'
import type {SessionPage} from '../runtime/control/session-page.ts'
import {isOutcome} from '../runtime/control/outcome.ts'
import {isRetryNotice} from '../runtime/control/call/notices.ts'
import {isProgressNotice} from '../runtime/control/call/notices.ts'
import {isSessionSlotId, isTelemetryNotice, type ActiveModel, type ModelResolutionSource, type ModelSettingsSpec, type SessionSlotView} from '../runtime/control/call/telemetry.ts'
import {isActivityNotice} from '../runtime/control/call/notices.ts'
import type {Receipt} from '../runtime/history/receipt.ts'
import type {Value} from '../runtime/memory/value.ts'
import {isObject} from '../utils/object.ts'
import layout from '../sdk/python/berry/observations.json' with {type: 'json'}

const historyRecords = new Map(Object.entries(layout.history.records))

// Published response records may grow informational fields. Commands use
// exact keys so an unsupported instruction is never silently accepted.
function fields(value: unknown, required: readonly string[]): value is Record<string, unknown> {
  return isObject(value) && required.every(key => Object.hasOwn(value, key))
}

export {isSessionSlotId}
export type {ActiveModel, Admission, ModelResolutionSource, ModelSettingsSpec, SessionConfiguration, SessionConfigureRequest, SessionModelOption, SessionModelsView, SessionObservation, SessionSlotView}
export type SessionEvent = Readonly<{type: 'admitted'; value: Admission}> | AttachmentEvent

export function runtimeIdentity(value: unknown): {id: string} {
  if (!fields(value, ['id']) || typeof value.id !== 'string' || !value.id) throw new Error('Invalid runtime identity')
  return {id: value.id}
}

export function receipt(value: unknown): Receipt {
  if (!fields(value, layout.receipt.fields) || typeof value.request !== 'string'
    || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < layout.receipt.minRevision
    || value.input !== null && typeof value.input !== 'string') {
    throw new Error('Invalid runtime receipt')
  }
  return {request: value.request, revision: value.revision, input: value.input}
}

export function admission(value: unknown): Admission {
  if (!fields(value, layout.admission) || typeof value.sessionId !== 'string' || !value.sessionId) throw new Error('Invalid session admission')
  return {sessionId: value.sessionId, receipt: receipt(value.receipt)}
}

export function searchResult(value: unknown, query: SearchQuery): SearchResult {
  const shape = layout.search
  if (!fields(value, shape.fields) || !Array.isArray(value.coverage) || value.coverage.length !== query.sessionIds.length
    || !Array.isArray(value.matches) || value.matches.length > (query.limit ?? shape.defaultLimit)) throw new Error('Invalid history search result')
  const sources = new Set(query.sessionIds)
  for (const item of value.coverage) {
    if (!fields(item, shape.coverage) || typeof item.session !== 'string' || !sources.delete(item.session)
      || !Number.isSafeInteger(item.revision) || Number(item.revision) < layout.history.minRevision || item.indexedThrough !== null
      && (!Number.isSafeInteger(item.indexedThrough) || Number(item.indexedThrough) < layout.history.minRevision || Number(item.indexedThrough) > Number(item.revision)))
      throw new Error('Invalid history search coverage')
  }
  for (const hit of value.matches) {
    if (!fields(hit, shape.match) || typeof hit.session !== 'string' || !query.sessionIds.includes(hit.session)
      || typeof hit.position !== 'string' || !hit.position || hit.position.length > layout.history.cursorLength
      || typeof hit.excerpt !== 'string' || !hit.excerpt || Array.from(hit.excerpt).length > shape.excerptLength)
      throw new Error('Invalid history search match')
  }
  return value as SearchResult
}

export function historyPage(value: unknown, session: string): HistoryPage {
  if (!fields(value, layout.history.fields) || value.session !== session
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < layout.history.minRevision || !Array.isArray(value.entries) || value.entries.length > layout.history.limit
    || value.next !== null && (typeof value.next !== 'string' || !value.next || value.next.length > layout.history.cursorLength)
    || value.entries.some(entry => {
      if (!isObject(entry) || typeof entry.type !== 'string') return true
      const record = historyRecords.get(entry.type)
      return !record || !fields(entry, record)
        || ['position', 'thread', 'call'].some(key => typeof entry[key] !== 'string' || !entry[key])
        || entry.parent !== undefined && entry.parent !== null && typeof entry.parent !== 'string'
    }))
    throw new Error('Invalid history page')
  return value as HistoryPage
}

// Lists and individual observations describe the same execution state.
function sessionSummary(data: unknown): data is Record<string, unknown> {
  const summary = layout.session
  return fields(data, summary.fields) && typeof data.id === 'string' && !!data.id && typeof data.status === 'string' && summary.statuses.includes(data.status)
    && typeof data.persist === 'boolean' && Number.isSafeInteger(data.revision) && Number(data.revision) >= summary.minRevision
    && Number.isSafeInteger(data.generation) && Number(data.generation) >= summary.minGeneration
    && Number.isSafeInteger(data.createdAt) && Number(data.createdAt) >= summary.minTimestamp
    && (data.updatedAt === null || Number.isSafeInteger(data.updatedAt) && Number(data.updatedAt) >= Number(data.createdAt))
    && (data.title === undefined || typeof data.title === 'string' && !!data.title)
    && (data.binding === undefined || typeof data.binding === 'string' && !!data.binding)
    && (data.agent === undefined || typeof data.agent === 'string' && !!data.agent)
}

export function sessionPage(value: unknown): SessionPage {
  if (!fields(value, layout.session.pageFields) || !Array.isArray(value.items) || value.items.length > layout.session.limit
    || value.next !== null && (typeof value.next !== 'string' || !value.items.length || !value.next || value.next.length > layout.session.cursorLength)
    || value.items.some(item => !sessionSummary(item)))
    throw new Error('Invalid session page')
  return value as SessionPage
}

export function observation(data: unknown, session: string): SessionObservation {
  if (!sessionSummary(data)
    || data.id !== session || !fields(data.call, layout.call.fields) || data.call.createdAt !== data.createdAt
    || typeof data.call.id !== 'string' || !data.call.id
    || data.call.outcome != null && !isOutcome(data.call.outcome)) {
    throw new Error('Invalid session observation')
  }
  return data as SessionObservation
}

// The wire carries a value on every frame. Only the runtime defines the set
// of accepted outcomes. A disconnect carries no execution status.
export function sessionEvent(data: unknown): SessionEvent {
  if (fields(data, ['type', 'value'])) {
    const {type, value} = data
    if (type === 'output' || type === 'input' || type === 'activity') {
      if (data.position !== undefined && (typeof data.position !== 'string' || !data.position)
        || data.more !== undefined && typeof data.more !== 'boolean') throw new Error('Invalid session event position')
      const cursor = {...(data.position !== undefined && {position: data.position}), ...(data.more !== undefined && {more: data.more})}
      if (type !== 'activity') return {type, value: value as Value, ...cursor}
      if (isActivityNotice(value)) return {type, value, ...cursor}
    }
    if (type === 'admitted') return {type, value: admission(value)}
    if (type === 'detached' && value === null) return {type, value}
    if (type === 'outcome' && isOutcome(value)) return {type, value}
    if (type === 'retry' && isRetryNotice(value)) return {type, value}
    if (type === 'progress' && isProgressNotice(value)) return {type, value}
    if (type === 'telemetry' && isTelemetryNotice(value)) return {type, value}
  }
  throw new Error('Invalid session event')
}
