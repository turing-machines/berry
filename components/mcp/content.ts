import type {ToolResult} from '../../machine/control/tool.ts'
import {readContent, type Part} from '../../machine/ports/content.ts'
import {isObject} from '../../utils/object.ts'
import {encode, type Json} from '../../machine/memory/value.ts'

// The original protocol reply is retained by the operation owner. This is its
// common Content projection, shared by model input, ports and file viewers.
// MCP _meta belongs to the host/app, never to the language model.
export function mcpContent(outcome: ToolResult, output = false): {result: ToolResult; attachments: Part[]} {
  const envelope = outcome.content
  if (!isObject(envelope) || !isObject(envelope.result)) return {result: outcome, attachments: []}
  const parts: Part[] = [], attachments: Part[] = [], content: Json[] = []
  let invalid = false
  for (const item of Array.isArray(envelope.result.content) ? envelope.result.content : []) {
    if (!isObject(item)) {content.push(item); continue}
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
    if (!part) {if (model) content.push(publicItem as Json); continue}
    try {
      readContent({parts: [part]})
      if (user) attachments.push(part)
      if (model) {
        parts.push(part)
        content.push({type: String(item.type), mediaType: part.mediaType, attachment: parts.length,
          ...('url' in part ? {uri: part.url} : {}), ...(part.filename ? {name: part.filename} : {})})
      }
    } catch {
      invalid = true
      // Preserve the exact original in the receipt; malformed external media
      // cannot become a local file or an executable URL through presentation.
      if (model) content.push({type: String(item.type), error: 'The original media item could not be represented as an attachment. The reply is retained; do not replay the Tool.'})
    }
  }
  const {_meta, requestState, ...result} = envelope.result
  return {result: {...outcome, isError: outcome.isError || invalid, content: {parts: [{text: encode({...envelope, result: {...result, content},
    presentation: {ui: 'not-published', attachments: attachments.length, attachmentOutput: output ? 'connected' : 'result-only',
      notice: 'This connection uses normal text/file delivery; no provider widget is mounted or expected. Pending external work still requires an available completion operation. Attachments with connected output are already delivered to the user; do not publish duplicates.'}})}, ...parts]}}, attachments}
}
