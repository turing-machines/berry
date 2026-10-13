import type {CallToolResult, ContentBlock} from '@modelcontextprotocol/client'
import {readContent, type Content, type Part} from '../../machine/ports/content.ts'
import type {Outcome} from '../../machine/control/call.ts'

// Foreign links remain observations. Translating a result never fetches a URL,
// reads a machine file, or treats an embedded resource as a new grant.
export function mcpResultContent(result: CallToolResult): Content {
  const parts: Part[] = result.content.map(block => {
    switch (block.type) {
      case 'text': return {text: block.text}
      case 'image': case 'audio': return {mediaType: block.mimeType, raw: block.data}
      case 'resource': return 'text' in block.resource ? {text: block.resource.text}
        : {mediaType: block.resource.mimeType ?? 'application/octet-stream', raw: block.resource.blob}
      case 'resource_link': return {text: JSON.stringify(block)}
    }
  })
  const content = {parts}
  if (parts.length) readContent(content)
  return content
}

export function mcpOutcome(outcome: Outcome): CallToolResult {
  const native = readContent(outcome.content)
  if (!native) return {isError: outcome.status !== 'completed', content: [{type: 'text', text: JSON.stringify(outcome)}]}
  const content: ContentBlock[] = [{type: 'text', text: JSON.stringify({status: outcome.status})}]
  for (const part of native.parts) {
    if ('text' in part) content.push({type: 'text', text: part.text})
    else if ('raw' in part && part.mediaType.startsWith('image/')) content.push({type: 'image', mimeType: part.mediaType, data: part.raw})
    else if ('raw' in part && part.mediaType.startsWith('audio/')) content.push({type: 'audio', mimeType: part.mediaType, data: part.raw})
    else if ('raw' in part) content.push({type: 'resource', resource: {uri: 'berry:tool-result', mimeType: part.mediaType, blob: part.raw}})
    else content.push({type: 'text', text: JSON.stringify(part)})
  }
  return {isError: outcome.status !== 'completed', content}
}
