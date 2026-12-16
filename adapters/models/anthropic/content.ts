import type {Value} from '../../../runtime/memory/value.ts'
import type {Parts} from '../content.ts'
import {MediaRepresentationError} from '../media-representation-error.ts'

export function userContent(content: Parts): string | Value[] {
  if (typeof content === 'string') return content
  return content.map(part => {
    if ('text' in part) return {type: 'text', text: part.text}
    const {mime, source} = part
    if ('retained' in source) return source
    if (mime.essence === 'text/plain' && 'raw' in source
      && Object.entries(mime.parameters).every(([key, value]) => key === 'charset' && value.toLowerCase() === 'utf-8')) {
      let text: string
      try {text = new TextDecoder('utf-8', {fatal: true}).decode(Buffer.from(source.raw, 'base64'))}
      catch {throw new MediaRepresentationError('The attached text document is not valid UTF-8')}
      return {type: 'document', source: {type: 'text', media_type: 'text/plain', data: text},
        ...(part.filename ? {title: part.filename} : {})}
    }
    if (Object.keys(mime.parameters).length) throw new MediaRepresentationError('Unsupported media type parameters')
    const type = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(mime.essence) ? 'image'
      : mime.essence === 'application/pdf' ? 'document' : undefined
    if (!type) throw new MediaRepresentationError('Unsupported Anthropic input media type')
    return {type, source: 'url' in source ? {type: 'url', url: source.url}
      : {type: 'base64', media_type: mime.essence, data: source.raw}}
  })
}
