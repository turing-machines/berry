import type {Api} from '../../shared/api.ts'
import {readTranscript, readTranscriptChunk, type Transcript, type TranscriptEntry} from '../../../machine/ports/transcript.ts'
import {readContent, type Part} from '../../../machine/ports/content.ts'
import type {Json} from '../../../machine/memory/value.ts'
import type {ActivityReport, ReportStatus} from '../../../machine/ports/report.ts'

// A retained text observation can name a call and later report only its status.
// Join by the captured identity, never by adjacent text or a guessed Tool name.
// These remain advisory reports; reading them grants no execution authority.
export class TranscriptActivities {
  readonly #reports = new Map<string, ActivityReport>()
  read(entry: TranscriptEntry): ActivityReport | undefined {
    if (entry.report) return entry.report
    if (entry.role !== 'activity' || !entry.text.trim()) return
    const key = JSON.stringify(entry.nativeId ? ['call', entry.nativeId] : ['entry', entry.ordinal])
    const status = /^(pending|running|in_progress|completed|failed|unknown)$/.exec(entry.text.trim())
    const previous = this.#reports.get(key), id = previous?.id ?? 'transcript-entry:' + entry.ordinal
    if (status && !previous) return // An isolated status has no operation to describe.
    const suffix = !entry.text.includes('\n') ? / — (pending|running|in_progress|completed|failed|unknown)$/.exec(entry.text) : null
    const text = suffix ? entry.text.slice(0, suffix.index) : entry.text
    const state = status?.[1] ?? suffix?.[1]
    const report: ActivityReport = status ? {...previous!, status: (state === 'in_progress' ? 'running' : state) as ReportStatus}
      : {type: 'activity.report', id, title: text.trimStart().split(/\r?\n/, 1)[0]!.slice(0, 160),
        status: state === 'in_progress' ? 'running' : (state as ReportStatus | undefined) ?? 'unknown',
        ...(text.includes('\n') || text.length > 160 ? {code: {text: text.slice(0, 65536)}} : {}),
        ...(text.length > 65536 ? {abbreviated: true} : {})}
    this.#reports.set(key, report)
    return report
  }
}

export type TranscriptPage = Readonly<{manifest: Transcript; start: number; end: number; entries: readonly TranscriptEntry[]}>
export type TranscriptPosition = Readonly<{reference: string; ordinal: number}>

export function concatTranscriptContent(left: Json, right: Json): Json {
  if (typeof left === 'string' && typeof right === 'string') return left + right
  const parts: Part[] = [...(typeof left === 'string' ? [{text: left}] : readContent(left)!.parts)]
  for (const part of typeof right === 'string' ? [{text: right}] : readContent(right)!.parts) {
    const previous = parts.at(-1)
    if ('text' in part && previous && 'text' in previous) parts[parts.length - 1] = {text: previous.text + part.text}
    else parts.push(part)
  }
  return {parts}
}

// Immutable transcript ordinals belong to their capture, not to the Port's
// cursor. Read a bounded overlapping window without loading the whole capture.
export async function transcriptPage(api: Api, reference: string, signal: AbortSignal,
  query: Readonly<{before?: number; after?: number; around?: number}> = {}): Promise<TranscriptPage> {
  const manifest = readTranscript(await api.value(reference, signal)), total = manifest.entries
  const start = Math.max(0, query.around !== undefined ? query.around - 20 : query.before !== undefined ? query.before - 40
    : query.after !== undefined ? query.after - 20 : total - 60)
  const end = Math.min(total, query.around !== undefined ? query.around + 40 : query.before !== undefined ? query.before + 20
    : query.after !== undefined ? query.after + 40 : total)
  if (start >= end) return {manifest, start, end, entries: []}
  const chunks = new Map<number, readonly TranscriptEntry[]>()
  const read = async (index: number) => {
    if (!chunks.has(index)) {
      const chunk = manifest.chunks[index]
      if (!chunk) throw new Error('Conversation transcript has a gap')
      chunks.set(index, readTranscriptChunk(await api.value(chunk.$ref, signal)))
    }
    const entries = chunks.get(index)!
    if (!entries.length || entries.some((entry, i) => entry.ordinal !== entries[0]!.ordinal + i))
      throw new Error('Conversation transcript has a gap')
    return entries
  }
  let low = 0, high = manifest.chunks.length
  while (low < high) {
    const middle = (low + high) >>> 1, chunk = await read(middle)
    if (chunk.at(-1)!.ordinal < start) low = middle + 1
    else high = middle
  }
  const entries: TranscriptEntry[] = []
  const activities = new TranscriptActivities()
  for (let index = low; entries.length < end - start; index++) {
    for (const entry of await read(index)) {
      const report = activities.read(entry)
      if (entry.ordinal >= start && entry.ordinal < end) {
        if (entry.ordinal !== start + entries.length) throw new Error('Conversation transcript has a gap')
        entries.push(report ? {...entry, report} : entry)
      }
    }
  }
  return {manifest, start, end, entries}
}
