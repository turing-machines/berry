import type {Json} from '../memory/value.ts'
import {isReference, type Reference} from '../memory/reference.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {readContent, type Content} from './content.ts'
import {readActivityReport, type ActivityReport} from './report.ts'

export type TranscriptEntry = Readonly<{ordinal: number; role: 'user' | 'assistant' | 'activity'; text: string; nativeId?: string; at?: string; content?: Content; report?: ActivityReport}>
export type Transcript = Readonly<{type: 'conversation.transcript'; version: 1; source: Json; capture: string;
  coverage: 'complete' | 'partial' | 'unavailable'; entries: number; chunks: readonly Reference[]; updates?: readonly Reference[]; reason?: string}>
export function readTranscript(value: unknown): Transcript {
  if (!isObject(value) || !hasKeys(value, ['type', 'version', 'source', 'capture', 'coverage', 'entries', 'chunks'], ['reason', 'updates'])
    || value.type !== 'conversation.transcript' || value.version !== 1 || typeof value.capture !== 'string'
    || !['complete', 'partial', 'unavailable'].includes(String(value.coverage)) || !Number.isSafeInteger(value.entries) || Number(value.entries) < 0
    || !Array.isArray(value.chunks) || value.chunks.length > 1024 || value.chunks.some(item => !isReference(item as Json))
    || value.updates !== undefined && (!Array.isArray(value.updates) || value.updates.length > 1024 || value.updates.some(item => !isReference(item as Json)))
    || value.reason !== undefined && typeof value.reason !== 'string') throw new Error('Invalid conversation transcript')
  return value as Transcript
}
export function readTranscriptChunk(value: unknown): readonly TranscriptEntry[] {
  if (!Array.isArray(value) || value.length > 1024 || value.some(item => !isObject(item)
    || !hasKeys(item, ['ordinal', 'role', 'text'], ['nativeId', 'at', 'content', 'report']) || !Number.isSafeInteger(item.ordinal) || Number(item.ordinal) < 0
    || !['user', 'assistant', 'activity'].includes(String(item.role)) || typeof item.text !== 'string'
    || item.nativeId !== undefined && typeof item.nativeId !== 'string' || item.at !== undefined && typeof item.at !== 'string'
    || item.content !== undefined && !readContent(item.content as Json)
    || item.report !== undefined && (item.role !== 'activity' || !readActivityReport(item.report)))) throw new Error('Invalid transcript chunk')
  // Every activity reaches the common report consumer, including retained
  // observations that contain only literal text. Missing protocol structure
  // stays unknown; displaying those bytes never invents a call or its status.
  return (value as readonly TranscriptEntry[]).map(entry => entry.role === 'activity' && !entry.report
    ? {...entry, report: {type: 'activity.report', id: 'transcript-entry:' + entry.ordinal,
      title: 'Agent activity', status: 'unknown', code: {text: entry.text.slice(0, 65536)},
      ...(entry.text.length > 65536 ? {abbreviated: true} : {})}}
    : entry)
}

