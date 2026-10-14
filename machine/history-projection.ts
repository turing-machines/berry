import {address, type Json} from './memory/value.ts'
import {reference, type Reference} from './memory/reference.ts'
import type {ContentReader} from './memory/retained.ts'
import {readTranscript, readTranscriptChunk} from './ports/transcript.ts'
import {isObject} from '../utils/object.ts'

export type HistorySpan = Readonly<{text: string; role: string; source: Record<string, Json>}>

// Only public message text is projected. Captured program state, model-private
// reasoning and arbitrary linked Content never become searchable by reachability.
export async function* projectHistory(memory: ContentReader, root: Reference, source: Record<string, Json>, role: string,
  signal: AbortSignal, transcript = false, message = true): AsyncIterable<readonly HistorySpan[]> {
  if (!message) return
  const selected = await memory.get(root.$ref)
  signal.throwIfAborted()
  const fields: {value: Reference; path: (string | number)[]; text: string; role: string; source: Record<string, Json>}[] = []
  const spans = function* (field: typeof fields[number]): Iterable<HistorySpan> {
    const bytes = Buffer.from(field.text, 'utf8'), digest = address(field.text)
    for (let offset = 0; offset < bytes.length;) {
      signal.throwIfAborted()
      let end = Math.min(offset + 2048, bytes.length)
      while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
      const text = bytes.subarray(offset, end).toString('utf8')
      if (text.trim()) yield {text, role: field.role, source: {...field.source,
        value: field.value.$ref, path: field.path, digest, startByte: offset, endByte: end}}
      offset = end
    }
  }
  let batch: HistorySpan[] = []
  const flush = function* (field: typeof fields[number]) {
    for (const span of spans(field)) {batch.push(span); if (batch.length === 8) {yield batch; batch = []}}
  }
  const imported = !transcript && role === 'assistant' && isObject(selected) && selected.type === 'conversation.history' && isObject(selected.transcript)
    && typeof selected.transcript.$ref === 'string' ? reference(selected.transcript.$ref) : undefined
  if (transcript || imported) {
    const capture = imported ?? root
    const manifest = readTranscript(imported ? await memory.get(imported.$ref) : selected)
    for (let chunk = 0; chunk < manifest.chunks.length; chunk++) {
      signal.throwIfAborted()
      const value = manifest.chunks[chunk]!, entries = readTranscriptChunk(await memory.get(value.$ref))
      for (const [entry, item] of entries.entries()) if (item.role !== 'activity') {
        yield* flush({value, path: [entry, 'text'], text: item.text, role: item.role,
          source: {...source, transcript: capture.$ref, chunk, entry, ordinal: item.ordinal}})
      }
    }
  } else {
    let content = selected, path: (string | number)[] = []
    if (isObject(content) && content.type === 'response.completed') {
      content = isObject(content.response) ? content.response.content ?? null : null
      path = ['response', 'content']
    } else if (isObject(content) && typeof content.type === 'string') return
    if (typeof content === 'string') fields.push({value: root, path, text: content, role, source})
    else if (isObject(content) && Array.isArray(content.parts)) for (const [index, part] of content.parts.entries()) {
      if (isObject(part) && typeof part.text === 'string') fields.push({value: root, path: [...path, 'parts', index, 'text'], text: part.text, role, source})
    }
    for (const field of fields) yield* flush(field)
  }
  if (batch.length) yield batch
}

// A source boundary, not a user-selected corpus, owns each derived row.
export const historySourceKey = (kind: string, identity: string) => address([kind, identity]).slice(7)
