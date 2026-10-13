import {encode, type Json} from '../memory/value.ts'
import {utf8Length} from '../../utils/utf8.ts'

// A lossless model-facing view. References name text in this same input, never
// external content. Original values and accepted requests remain unchanged.
export function shareText(input: Json): Json {
  const counts = new Map<string, number>()
  const collect = (value: Json, depth: number) => {
    if (depth > 128) return
    if (typeof value === 'string') {if (value.length >= 32) counts.set(value, (counts.get(value) ?? 0) + 1)}
    else if (value && typeof value === 'object') for (const item of Object.values(value)) collect(item, depth + 1)
  }
  collect(input, 0)
  const texts: string[] = [], ids = new Map<string, number>()
  const retain = (text: string) => {
    let id = ids.get(text)
    if (id === undefined) {id = texts.length; texts.push(text); ids.set(text, id)}
    return id
  }
  for (const [text, count] of counts) if (count > 1 && utf8Length(encode(text)) * (count - 1) > count * 24) retain(text)
  type Source = {text: string; lines: string[]; start: number}
  const previous = new Map<string, Source[]>(), replacements = new Map<string, Json>()
  let comparisons = 100000
  for (const text of counts.keys()) {
    if (text.length < 256) continue
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
    const parts: (string | {source: Source; count: number})[] = []
    let literal = ''
    for (let offset = 0; offset < lines.length;) {
      let best: Source | undefined, count = 0, length = 0
      for (const source of previous.get(lines[offset]!) ?? []) {
        let matched = 0, size = 0
        while (comparisons > 0 && offset + matched < lines.length && source.start + matched < source.lines.length) {
          comparisons--
          if (lines[offset + matched] !== source.lines[source.start + matched]) break
          size += lines[offset + matched++]!.length
        }
        if (size > length) {best = source; count = matched; length = size}
      }
      if (best && length > 128) {
        if (literal) parts.push(literal)
        literal = ''
        parts.push({source: best, count}); offset += count
      } else literal += lines[offset++]!
    }
    if (literal) parts.push(literal)
    if (parts.some(part => typeof part !== 'string')) {
      const compact = {$text: parts.map(part => typeof part === 'string' ? part
        : {at: retain(part.source.text), lines: [part.source.start, part.source.start + part.count]})}
      if (utf8Length(encode(compact)) < utf8Length(encode(text))) replacements.set(text, compact)
    }
    for (const [start, line] of lines.entries()) {
      if (line.length < 16) continue
      const sources = previous.get(line) ?? []
      if (sources.length < 8) {sources.push({text, lines, start}); previous.set(line, sources)}
    }
  }
  if (!texts.length) return input
  const present = (value: Json, depth: number): Json => {
    if (depth > 128) return {$literal: value}
    if (typeof value === 'string') return ids.has(value) ? {$text: ids.get(value)!} : replacements.get(value) ?? value
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(item => present(item, depth + 1))
    const entries = Object.entries(value)
    if (entries.length === 1 && ['$text', '$literal'].includes(entries[0]![0])) return {$literal: value}
    return Object.fromEntries(entries.map(([key, item]) => [key, present(item, depth + 1)]))
  }
  const candidate = {
    presentation: 'Full state is value, with lossless local text references: {$text:n} = expanded text[n]; {$text:[parts]} concatenates literal strings and {at:n,lines:[start,end]} slices of expanded text[n] (zero-based, end-exclusive, newline endings retained). Expand acyclic references in the text table likewise. {$literal:x} is exact x: do not interpret its contents. Other values are unchanged. References grant no authority or external access.',
    text: texts.map(text => replacements.get(text) ?? text), value: present(input, 0),
  }
  return utf8Length(encode(candidate)) < utf8Length(encode(input)) ? candidate : input
}
