import type {ToolResult} from '../../machine/control/tool.ts'
import {readContent, type Part} from '../../machine/ports/content.ts'
import {isObject} from '../../utils/object.ts'
import {address, encode} from '../../machine/memory/value.ts'

// The original protocol reply is retained by the operation owner. This is its
// common Content projection, shared by model input, ports and file viewers.
// MCP _meta belongs to the host/app, never to the language model.
export function mcpContent(outcome: ToolResult, output = false): {result: ToolResult; attachments: Part[]} {
  const envelope = outcome.content
  if (!isObject(envelope) || !isObject(envelope.result)) return {result: outcome, attachments: []}
  const parts: Part[] = [], attachments: Part[] = []
  const structured = envelope.result.structuredContent
  if (structured !== undefined) parts.push({text: encode(structured)})
  // Some servers return the same long document both as a structured string and
  // as a text block with a short header. Keep the header and one verbatim body;
  // do not summarize prose or infer equivalence between different encodings.
  const documents: string[] = [], pending = [structured]
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string' && value.length >= 1024) documents.push(value)
    else if (Array.isArray(value)) {for (const item of value) pending.push(item)}
    else if (isObject(value)) {for (const item of Object.values(value)) pending.push(item)}
  }
  documents.sort((a, b) => b.length - a.length)
  if (envelope.validation !== undefined) parts.push({text: encode(envelope.validation)})
  let invalid = false
  for (const item of Array.isArray(envelope.result.content) ? envelope.result.content : []) {
    if (!isObject(item)) {parts.push({text: encode(item)}); continue}
    const {_meta, ...publicItem} = item
    const audience = isObject(item.annotations) && Array.isArray(item.annotations.audience) ? item.annotations.audience : undefined
    const model = !audience || audience.includes('assistant'), user = !audience || audience.includes('user')
    let part: Exclude<Part, {text: string}> | undefined
    if ((item.type === 'image' || item.type === 'audio') && typeof item.mimeType === 'string' && typeof item.data === 'string')
      part = {mediaType: item.mimeType, raw: item.data}
    if (item.type === 'resource_link' && typeof item.uri === 'string' && item.uri.startsWith('https:'))
      part = {mediaType: typeof item.mimeType === 'string' ? item.mimeType : 'application/octet-stream', url: item.uri,
        ...(typeof item.name === 'string' && item.name.trim() ? {filename: item.name} : {})}
    if (item.type === 'resource' && isObject(item.resource)) {
      const resource = item.resource
      const raw = typeof resource.blob === 'string' ? resource.blob
        : typeof resource.text === 'string' ? Buffer.from(resource.text).toString('base64') : undefined
      if (raw !== undefined) part = {mediaType: typeof resource.mimeType === 'string' ? resource.mimeType : 'text/plain', raw}
    }
    if (!part) {
      if (model) {
        let duplicate = false
        if (item.type === 'text' && typeof item.text === 'string' && structured !== undefined) {
          try {duplicate = address(JSON.parse(item.text)) === address(structured)} catch { /* Prose is independent content. */ }
        }
        if (!duplicate) {
          const text = item.type === 'text' && typeof item.text === 'string' ? item.text : undefined
          const repeated = text === undefined ? undefined : documents.find(document => text.endsWith(document))
          const prefix = repeated ? text!.slice(0, -repeated.length) : undefined
          if (prefix === undefined) parts.push({text: text ?? encode(publicItem)})
          else if (prefix.trim()) parts.push({text: prefix + '[The document text is included verbatim in structuredContent above.]'})
        }
      }
      continue
    }
    try {
      readContent({parts: [part]})
      if (user) attachments.push(part)
      if (model) {
        parts.push(part)
      }
    } catch {
      invalid = true
      // Preserve the exact original in the receipt; malformed external media
      // cannot become a local file or an executable URL through presentation.
      if (model) parts.push({text: 'The original media item could not be represented as an attachment. The reply is retained; do not replay the Tool.'})
    }
  }
  if (output && attachments.length) parts.push({text: 'These attachments are already delivered to the conversation. Do not attach them again.'})
  return {result: {...outcome, isError: outcome.isError || invalid,
    content: {parts: parts.length ? parts : [{text: '{}'}]}}, attachments}
}
