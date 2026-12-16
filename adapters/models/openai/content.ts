import type {Parts} from '../content.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import {MediaRepresentationError} from '../media-representation-error.ts'

export function userContent(content: Parts): string | Value[] {
  if (typeof content === 'string') return content
  return content.map(part => {
    if ('text' in part) return {type: 'input_text', text: part.text}
    const {mime, source} = part
    if ('retained' in source) return source
    const url = 'raw' in source ? mime.dataURL(source.raw) : source.url
    if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime.essence)) return {type: 'input_image', image_url: url}
    if (mime.essence === 'application/pdf') return 'raw' in source ? {type: 'input_file', filename: part.filename || 'document.pdf', file_data: url} : {type: 'input_file', file_url: url}
    throw new MediaRepresentationError('Unsupported OpenAI attachment')
  })
}
