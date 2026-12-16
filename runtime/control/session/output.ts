import type {HistoryEntryType, HistorySource} from '../history-page.ts'
import {HistorySnapshot} from '../history-snapshot.ts'
import {ObservationRefused} from '../observation-refused.ts'
import type {SessionHandle, SessionObservation} from './session.ts'
import {primaryCallId} from '../call/id.ts'
import {readInputId, writeOutputId} from '../../io/connection.ts'
import {JournalClosed} from '../../history/journal.ts'
import {historyValues, primaryMessage, type HistoryEntry} from '../history-entry.ts'
import {isReference} from '../../memory/reference.ts'
import type {Value} from '../../memory/value.ts'
import type {Outcome} from '../outcome.ts'
import type {RetryNotice} from '../call/notices.ts'
import type {ProgressNotice} from '../call/notices.ts'
import type {TelemetryNotice} from '../call/telemetry.ts'
import type {ActivityNotice} from '../call/notices.ts'
import {interrupted} from '../../../utils/promise.ts'
import {isObject} from '../../../utils/object.ts'
import {pageLimit} from '../session-page.ts'

const activityStringBudget = 4096
const activityTotalBudget = 16 * 1024
const activityShortString = 256
const activityMaxArray = 64
const activityMaxDepth = 6

function clipBoundary(text: string, index: number, forward: boolean): number {
  if (index <= 0 || index >= text.length) return index
  const code = text.charCodeAt(index)
  if (code >= 0xdc00 && code <= 0xdfff) return forward ? index + 1 : index - 1
  return index
}

// Bound externalized ($ref) tool payloads for the Observation Plane without
// dropping small metadata fields (paths, exit codes, byte counts, URLs) or
// leaking raw binary media attachments over SSE.
function compactActivityValue(value: Value, budget = {remaining: activityTotalBudget}, depth = 0): Value {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') {
    if (value.length <= activityShortString) return value
    const limit = Math.min(activityStringBudget, Math.max(activityShortString, budget.remaining))
    if (value.length <= limit) {
      budget.remaining = Math.max(0, budget.remaining - value.length)
      return value
    }
    const headEnd = clipBoundary(value, Math.floor(limit / 4), false)
    const tailStart = clipBoundary(value, value.length - Math.max(1, limit - headEnd - 3), true)
    const excerpt = value.slice(0, headEnd) + '\n…\n' + value.slice(tailStart)
    budget.remaining = Math.max(0, budget.remaining - excerpt.length)
    return excerpt
  }
  if (depth >= activityMaxDepth) return null
  if (Array.isArray(value)) {
    const out: Value[] = []
    for (let i = 0; i < value.length && i < activityMaxArray; i++) {
      out.push(compactActivityValue(value[i]!, budget, depth + 1))
    }
    return out
  }
  if (isObject(value)) {
    if (typeof value.mediaType === 'string' && typeof value.raw === 'string') {
      return {mediaType: value.mediaType}
    }
    const out: Record<string, Value> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = compactActivityValue(v, budget, depth + 1)
    }
    return out
  }
  return null
}

export type PortObservation = Readonly<{after?: string | undefined; tail?: number; includeInput?: boolean}>
type PortEvent<T extends 'input' | 'output'> = Readonly<{type: T; value: Value; position?: string; more?: boolean}>
type PositionedEvent = PortEvent<'input'> | PortEvent<'output'>
  | Readonly<{type: 'activity'; value: ActivityNotice; position?: string; more?: boolean}>
export type AttachmentEvent = PositionedEvent
  | Readonly<{type: 'outcome'; value: Outcome} | {type: 'detached'; value: null}
    | {type: 'retry'; value: RetryNotice} | {type: 'progress'; value: ProgressNotice} | {type: 'telemetry'; value: TelemetryNotice}>

type Source = HistorySource & {read(id: string, signal: AbortSignal): Promise<SessionObservation>}
type NextAttachment = () => Promise<SessionHandle | null>

const outputHistoryTypes: readonly HistoryEntryType[] = [
  'io.input', 'io.output', 'call.input', 'tool.call', 'tool.result', 'call.outcome',
]

export async function openOutput(source: Source, id: string, signal: AbortSignal, persist: boolean, handle: SessionHandle | null,
  {after, tail, includeInput = false}: PortObservation = {}, next?: NextAttachment) {
  if (tail !== undefined && (after !== undefined || !Number.isSafeInteger(tail) || tail < 0 || tail > pageLimit.maximum))
    throw new ObservationRefused('Invalid output window', 'INVALID_POSITION')
  const outcome = !handle && persist ? (await source.read(id, signal)).call.outcome : null
  if (!persist && !handle) return (async function* () {yield {type: 'detached' as const, value: null}})()
  // Subscribe before opening the initial snapshot so activities committed
  // during snapshot open still wake the reader, while earlier activities are
  // already in the snapshot and cause no redundant re-read.
  const reader = handle?.observePorts(includeInput, 'head')
  const snapshot = await HistorySnapshot.open(source, {sessionId: id, types: outputHistoryTypes, primaryPortsOnly: true,
    ...(after !== undefined && {from: after}),
    ...(tail !== undefined && {order: 'desc', limit: Math.max(1, tail)})}, signal)
  if (after !== undefined) {
    const entry = snapshot.first.entries[0]
    if (entry?.position !== after) throw new ObservationRefused('Expected a session history position', 'INVALID_POSITION')
  }
  return sessionOutput(source, id, handle, signal, after, includeInput, reader, snapshot, outcome, next, tail)
}

// History is the delivery source for every session. Draining the local port
// frees producer capacity and wakes the reader. A drain never acknowledges
// delivery on behalf of the observer.
async function* sessionOutput(source: Source, id: string, handle: SessionHandle | null,
  signal: AbortSignal, after: string | undefined, includeInput: boolean,
  reader?: ReturnType<SessionHandle['observePorts']>,
  snapshot?: HistorySnapshot, outcome?: Outcome | null, next?: NextAttachment, tail?: number): AsyncGenerator<AttachmentEvent> {
  const primary = primaryCallId(id)
  const readValue = historyValues(id, query => source.readValue(query, signal))
  const callBindings = new Map<string, {binding: string; name?: string; tool?: true; startedAt?: number}>()
  function activityBinding(entry: HistoryEntry) {
    if (typeof entry.binding !== 'string' || !entry.binding || entry.binding === readInputId || entry.binding === writeOutputId) return
    return {
      binding: entry.binding,
      ...(typeof entry.name === 'string' && entry.name && {name: entry.name}),
      ...((entry.type === 'tool.call' || entry.type === 'tool.result') && {tool: true as const}),
      ...(typeof entry.startedAt === 'number' && {startedAt: entry.startedAt}),
    }
  }
  async function project(entry: HistoryEntry): Promise<PositionedEvent | undefined> {
    const position = entry.position
    const message = primaryMessage(entry, primary)
    if (message && (includeInput || message.type === 'output')) {
      return {type: message.type, position, value: await readValue(entry, message.field)}
    }
    if ((entry.type === 'tool.call' || entry.type === 'call.input') && entry.call !== primary) {
      const meta = activityBinding(entry)
      if (!meta) return
      const {binding, name, tool, startedAt} = meta
      const parent = typeof entry.parent === 'string' ? entry.parent : null
      callBindings.set(entry.call, meta)
      // Named internal work exposes its lifetime without loading a model prompt.
      const input = entry.input === undefined || name && !tool ? undefined
        : isReference(entry.input) ? compactActivityValue(await readValue(entry, 'input')) : entry.input
      return {type: 'activity', position, value: {call: entry.call, parent, binding, ...(name && {name}), ...(tool && {tool}), phase: 'started',
        ...(startedAt !== undefined && {startedAt}), ...(input !== undefined && {input})}}
    }
    if ((entry.type === 'tool.result' || entry.type === 'call.outcome') && entry.call !== primary) {
      const meta = activityBinding(entry) ?? callBindings.get(entry.call)
      callBindings.delete(entry.call)
      if (!meta) return
      const parent = typeof entry.parent === 'string' ? entry.parent : null
      const rawOutcome = entry.outcome as Outcome | undefined
      if (!rawOutcome) return
      const endedAt = typeof entry.endedAt === 'number' && Number.isSafeInteger(entry.endedAt) && entry.endedAt >= 0 ? entry.endedAt : undefined
      const durationMs = typeof entry.durationMs === 'number' && Number.isSafeInteger(entry.durationMs) && entry.durationMs >= 0
        ? entry.durationMs
        : meta.startedAt !== undefined && endedAt !== undefined ? Math.max(0, endedAt - meta.startedAt) : undefined
      const result: Outcome = isReference(rawOutcome.value)
        ? {status: rawOutcome.status, value: compactActivityValue(await readValue(entry, 'outcome.value'))}
        : rawOutcome
      return {type: 'activity', position, value: {call: entry.call, parent, binding: meta.binding, ...(meta.name && {name: meta.name}),
        ...(meta.tool && {tool: meta.tool}), phase: 'finished', ...(durationMs !== undefined && {durationMs}), status: rawOutcome.status, outcome: result}}
    }
  }
  let revision: number | undefined
  if (snapshot && tail !== undefined) {
    // Look backwards at a pinned head. Retain recent port values and bounded
    // tool context. Both history and live entries use the same projection.
    revision = snapshot.first.revision
    const window: HistoryEntry[] = []
    let messages = 0, activities = 0
    if (tail) {
      pages: for await (const page of snapshot) {
        for (const entry of page.entries) {
          const message = primaryMessage(entry, primary)
          if (message && (includeInput || message.type === 'output')) {
            window.push(entry)
            if (++messages === tail) break pages
          } else if (activities < tail && entry.call !== primary
            && ['call.input', 'tool.call', 'call.outcome', 'tool.result'].includes(entry.type)) {
            window.push(entry)
            activities++
          }
        }
      }
    }
    let previous: PositionedEvent | undefined
    for (const entry of window.reverse()) {
      const event = await project(entry)
      if (!event) continue
      if (previous) yield {...previous, more: true}
      previous = event
    }
    if (previous) yield {...previous, more: false}
    snapshot = undefined
  }
  let ended = false
  // FIFO queue of ephemeral text already delivered live via ctx.stream,
  // consumed strictly by matching durable primary string outputs. Orthogonal
  // events (activity, input, structured objects) never discard pending text.
  const pendingStreams: {stream: AbortSignal; text: string}[] = []
  const maxPendingStreams = 16
  for (;;) {
    signal.throwIfAborted()
    snapshot ??= await HistorySnapshot.open(source, {sessionId: id, types: outputHistoryTypes, primaryPortsOnly: true,
      ...(revision !== undefined && {afterRevision: revision})}, signal)
    revision = snapshot.first.revision
    for await (const page of snapshot) {
      for (const entry of page.entries) {
        signal.throwIfAborted()
        if (entry.position === after) continue
        const event = await project(entry)
        if (!event) continue
        if (event.type === 'output' && typeof event.value === 'string' && pendingStreams.length) {
          const value = event.value
          const match = pendingStreams.findIndex(item => !item.stream.aborted && (item.text.startsWith(value) || value.startsWith(item.text)))
          if (match >= 0) {
            const current = pendingStreams[match]!
            const rest = value.slice(current.text.length)
            current.text = current.text.slice(value.length)
            pendingStreams.splice(0, current.text ? match : match + 1)
            if (rest) yield {...event, value: rest}
            continue
          }
        }
        yield event
      }
    }
    snapshot = undefined
    if (!handle || ended) {
      // The primary port closes after its final journal decision. Its observer
      // can deliver that outcome while the host drains the same connection.
      if (handle) {
        try {outcome = handle.readCall(primary).outcome ?? (await interrupted(handle.done, signal)).thread.call.outcome}
        catch (error) {if (!(error instanceof JournalClosed)) throw error}
      }
      if (!outcome && next) {
        handle = await next()
        reader = handle?.observePorts(includeInput, 'head')
        ended = false
        if (!handle) outcome = (await source.read(id, signal)).call.outcome
        continue
      }
      yield outcome ? {type: 'outcome', value: outcome} : {type: 'detached', value: null}
      return
    }
    try {
      // Ephemeral notices (retry, progress, telemetry, live text stream) never
      // commit History entries; yield them directly without reopening HistorySnapshot.
      for (;;) {
        const message = await reader!.read(signal)
        if (!message.done && (message.type === 'retry' || message.type === 'progress' || message.type === 'telemetry')) {
          yield {type: message.type, value: message.value} as AttachmentEvent
          continue
        }
        if (!message.done && message.type === 'stream') {
          if (message.stream.aborted) continue
          // Only show a contiguous prefix. History supplies the rest after a gap.
          const current = pendingStreams.find(item => item.stream === message.stream)
          if (message.offset !== (current?.text.length ?? 0)) continue
          if (current) current.text += message.value
          else {
            pendingStreams.push({stream: message.stream, text: message.value})
            if (pendingStreams.length > maxPendingStreams) pendingStreams.shift()
          }
          yield {type: 'output', value: message.value}
          continue
        }
        ended = message.done === true
        break
      }
    } catch (error) {
      if (error instanceof ObservationRefused && error.reason === 'OUTPUT_EXPIRED') continue
      if (!(error instanceof JournalClosed)) throw error
      handle = null
    }
  }
}
