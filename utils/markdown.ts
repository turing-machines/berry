// Find an explicit fenced block without interpreting fences inside code examples.
// The original body stays data; this function neither parses nor executes it.
export function fencedCode(text: string, language: string, streaming = false): {before: string; body: string; after: string; closed: boolean} | undefined {
  if (!streaming && !text.includes('```' + language) && !text.includes('~~~' + language)) return undefined
  const lines = text.split('\n')
  let fence = '', start = -1
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trimEnd()
    if (fence) {
      if (line === fence) {
        if (start >= 0) return {before: lines.slice(0, start).join('\n').trimEnd(), body: lines.slice(start + 1, index).join('\n'),
          after: lines.slice(index + 1).join('\n').trimStart(), closed: true}
        fence = ''
      }
      continue
    }
    // An unfinished opening line has no content yet. Keep its possible protocol
    // marker out of prose until the stream identifies the block. Ordinary code
    // and quoted examples retain their own fence and are never reinterpreted.
    if (streaming && index === lines.length - 1) {
      const opening = /^(`{1,}|~{1,})([^`~]*)$/.exec(line)
      if (opening && language.startsWith(opening[2]!) && (opening[1]!.length >= 3 || !opening[2]))
        return {before: lines.slice(0, index).join('\n').trimEnd(), body: '', after: '', closed: false}
    }
    const opening = /^(`{3,}|~{3,})(.*)$/.exec(line)
    if (opening) {fence = opening[1]!; if (opening[2] === language) start = index}
  }
  if (start >= 0) return {before: lines.slice(0, start).join('\n').trimEnd(), body: lines.slice(start + 1).join('\n'), after: '', closed: false}
}

// YAML frontmatter as native sources and Agent Skills write it: a first line of
// three hyphens (after an optional byte order mark), the YAML, and a closing
// line of three hyphens. The body is everything after it. Neither is parsed here.
export function frontmatter(text: string): {source: string; yaml: string; body: string} | undefined {
  const match = /^(?:﻿)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  return match ? {source: match[0], yaml: match[1]!, body: text.slice(match[0].length)} : undefined
}
