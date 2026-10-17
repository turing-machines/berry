import type {CallToolResult, ContentBlock} from '@modelcontextprotocol/client'
import {readContent} from '../../machine/ports/content.ts'
import {encode} from '../../machine/memory/value.ts'
import type {Outcome} from '../../machine/control/call.ts'

export function mcpOutcome(outcome: Outcome): CallToolResult {
  const native = readContent(outcome.content)
  if (!native) return {isError: outcome.status !== 'completed', content: [{type: 'text', text: JSON.stringify(outcome)}]}
  const content: ContentBlock[] = [{type: 'text', text: JSON.stringify({status: outcome.status})}]
  for (const part of native.parts) {
    if ('text' in part) content.push({type: 'text', text: part.text})
    else if ('data' in part) content.push({type: 'text', text: encode(part.data)})
    else if ('raw' in part && part.mediaType.startsWith('image/')) content.push({type: 'image', mimeType: part.mediaType, data: part.raw})
    else if ('raw' in part && part.mediaType.startsWith('audio/')) content.push({type: 'audio', mimeType: part.mediaType, data: part.raw})
    else if ('raw' in part) content.push({type: 'resource', resource: {uri: 'berry:tool-result', mimeType: part.mediaType, blob: part.raw}})
    else content.push({type: 'text', text: JSON.stringify(part)})
  }
  return {isError: outcome.status !== 'completed', content}
}
