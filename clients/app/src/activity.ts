import type {Api, Observation, Page} from '../../shared/api.ts'
import { isObject } from '../../../utils/object.ts'
import {isReference} from '../../../machine/memory/reference.ts'
import type {Json} from '../../../machine/memory/value.ts'
import {readActivityReport, type ActivityReport} from '../../../machine/ports/report.ts'
import {readTranscript, readTranscriptChunk} from '../../../machine/ports/transcript.ts'
import {TranscriptActivities} from './transcript.ts'

export const activityReportId = (execution: string, source: string, id: string) => JSON.stringify(['activity', execution, source, id])

// Reports are ordinary immutable output, including captured conversation
// history. Read every original page once and replace only a report's own latest
// snapshot. This observer neither dispatches work nor invents admitted calls.
export class ActivityReports {
  #cursor = 0
  readonly #reports = new Map<string, ActivityReport>()
  readonly #transcripts = new Set<string>()
  get items() {return [...this.#reports].map(([id, report]) => ({id, report}))}
  async *refresh(api: Api, id: string, scope: 'instances' | 'executions', signal: AbortSignal) {
    for (;;) {
      const page = scope === 'instances' ? await api.history(id, signal, {after: this.#cursor}) : await api.read(id, this.#cursor, signal)
      if (page.cursor < this.#cursor || page.more && page.cursor === this.#cursor) throw new Error('Activity output did not advance')
      for (const record of page.records) {
        const execution = 'executionId' in record ? String(record.executionId) : id
        await this.#read(api, execution, record, signal)
      }
      this.#cursor = page.cursor
      yield this.items
      if (!page.more) return
    }
  }
  async #read(api: Api, execution: string, record: Page['records'][number], signal: AbortSignal) {
    if (record.direction !== 'output' || record.kind !== 'message') return
    const report = readActivityReport(record.content)
    if (report) {
      const source = record.source && 'execution' in record.source ? record.source.execution : execution
      this.#reports.set(activityReportId(execution, source, report.id), report)
    } else if (isObject(record.content) && record.content.type === 'conversation.history' && isReference(record.content.transcript as Json)) {
      const reference = (record.content.transcript as {$ref: string}).$ref
      if (this.#transcripts.has(reference)) return
      const manifest = readTranscript(await api.value(reference, signal))
      const activities = new TranscriptActivities()
      let ordinal = 0
      for (const chunk of manifest.chunks) for (const entry of readTranscriptChunk(await api.value(chunk.$ref, signal))) {
        if (entry.ordinal !== ordinal++) throw new Error('Activity transcript has a gap')
        const report = activities.read(entry)
        if (report) this.#reports.set(activityReportId(reference, reference, report.id), report)
      }
      if (ordinal !== manifest.entries) throw new Error('Activity transcript has a gap')
      this.#transcripts.add(reference)
    }
  }
}

// Observation lists calls in journal order, with parents before descendants.
// Parentage determines only the gutter; it must never reorder the feed.
export function activityRows(calls: Observation['calls']) {
  const depths = new Map<string, number>()
  return calls.map(call => {
    const parentDepth = call.parentCallId === null ? undefined : depths.get(call.parentCallId)
    const depth = parentDepth === undefined ? 0 : parentDepth + 1
    depths.set(call.id, depth)
    return {call, depth}
  })
}

export function activityWait(call: Observation['calls'][number], now: number): string | undefined {
  if (call.status === 'pending' && call.retry) {
    const seconds = Math.max(0, Math.ceil((call.retry.at - now) / 1000)), attempt = call.attempts?.length ?? 1
    const operation = call.retry.mode === 'recover' ? 'original operation observation' : 'resource request'
    return seconds > 0 ? `Retry ${attempt} · waiting ${seconds}s before ${operation}` : `Retry ${attempt} · waiting for ${operation} capacity`
  }
  const progress = call.progress?.content
  if (call.status !== 'running' || !isObject(progress) || progress.type !== 'retry'
    || typeof progress.resume_at !== 'number' || typeof progress.attempt !== 'number') return undefined
  const seconds = Math.max(0, Math.ceil((progress.resume_at - now) / 1000))
  return seconds > 0 ? `Retry ${progress.attempt} · waiting ${seconds}s before sending` : `Retry ${progress.attempt} · waiting for request to resume`
}

// Provider accounting replaces the live estimate. Parent routine calls do not
// duplicate a child's usage, and an absent counter never means zero tokens.
export function activityUsage(call: Observation['calls'][number], now: number) {
  const value = call.progress?.content
  const progress = isObject(value) && value.type === 'usage' ? value : undefined
  const number = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  const format = (value: unknown) => number(value)?.toLocaleString('en-US') ?? '—'
  const usage = call.usage ?? progress
  if (!usage) return undefined
  const estimated = !call.usage && progress?.estimated === true
  const tokens = `Input ${format(usage.input_tokens)} · Output ${estimated ? '≈' : ''}${format(usage.output_tokens)} tokens`
  const reasoning = call.usage?.reasoning_tokens
  const stage = progress?.phase === 'reasoning' ? 'Thinking' : progress?.phase === 'tool_calls' ? 'Writing tool arguments' : 'Generating'
  const at = number(progress?.at)
  return {
    tokens: tokens + (reasoning == null ? '' : ` · Reasoning ${format(reasoning)}`),
    detail: call.status === 'running' && progress
      ? `${stage} · ${format(progress.received_chars)} characters received${at === undefined ? '' : ` · ${Math.max(0, Math.floor((now - at) / 1000))}s since update`}`
      : estimated ? 'Partial estimate; final usage unavailable' : undefined,
  }
}

// A checkpoint names where bounded work stopped and keeps the exact input for
// its continuation; the input itself is evidence for Activity readers, not a
// headline. Other content is shown as recorded.
export function outcomeText(content: unknown): string {
  if (typeof content === 'string') return content
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const {reason, position} = content as {reason?: unknown; position?: unknown}
    if (typeof reason === 'string' && typeof position === 'string') return `${reason} at ${position}${'input' in content ? '; the input is retained for continuation' : ''}`
  }
  return JSON.stringify(content)
}

// Cloud refused a response before admitting it, such as for exhausted credits.
// Its own message tells the person what to do; nothing ran or was charged.
export function cloudRefusal(content: unknown): string | undefined {
  const error = content && typeof content === 'object' ? (content as {error?: unknown}).error : undefined
  if (!error || typeof error !== 'object') return undefined
  const {type, message} = error as {type?: unknown; message?: unknown}
  return type === 'cloud_refusal' && typeof message === 'string' && message ? message : undefined
}
