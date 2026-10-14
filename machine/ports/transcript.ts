import type {Json} from '../memory/value.ts'
import {isReference, type Reference} from '../memory/reference.ts'
import {isObject, hasKeys} from '../../utils/object.ts'

export type TranscriptEntry = Readonly<{ordinal: number; role: 'user' | 'assistant' | 'activity'; text: string; nativeId?: string; at?: string}>
export type Transcript = Readonly<{type: 'conversation.transcript'; version: 1; source: Json; capture: string;
  coverage: 'complete' | 'partial' | 'unavailable'; entries: number; chunks: readonly Reference[]; reason?: string}>
export function readTranscript(value: unknown): Transcript {
  if (!isObject(value) || !hasKeys(value, ['type', 'version', 'source', 'capture', 'coverage', 'entries', 'chunks'], ['reason'])
    || value.type !== 'conversation.transcript' || value.version !== 1 || typeof value.capture !== 'string'
    || !['complete', 'partial', 'unavailable'].includes(String(value.coverage)) || !Number.isSafeInteger(value.entries) || Number(value.entries) < 0
    || !Array.isArray(value.chunks) || value.chunks.length > 1024 || value.chunks.some(item => !isReference(item as Json))
    || value.reason !== undefined && typeof value.reason !== 'string') throw new Error('Invalid conversation transcript')
  return value as Transcript
}
export function readTranscriptChunk(value: unknown): readonly TranscriptEntry[] {
  if (!Array.isArray(value) || value.length > 1024 || value.some(item => !isObject(item)
    || !hasKeys(item, ['ordinal', 'role', 'text'], ['nativeId', 'at']) || !Number.isSafeInteger(item.ordinal) || Number(item.ordinal) < 0
    || !['user', 'assistant', 'activity'].includes(String(item.role)) || typeof item.text !== 'string'
    || item.nativeId !== undefined && typeof item.nativeId !== 'string' || item.at !== undefined && typeof item.at !== 'string')) throw new Error('Invalid transcript chunk')
  return value as readonly TranscriptEntry[]
}

