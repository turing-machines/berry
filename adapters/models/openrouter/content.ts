import type {Value} from '../../../runtime/memory/value.ts'
import type {Parts} from '../content.ts'
import {MediaRepresentationError} from '../media-representation-error.ts'

export function userContent(content: Parts): string | Value[] {
  if (typeof content === 'string') return content
  return content.map(part => {
    if ('text' in part) return {type: 'text', text: part.text}
    const {mime, source} = part
    if ('retained' in source) return source
    if (Object.keys(mime.parameters).length) throw new MediaRepresentationError('Unsupported media type parameters')
    const url = 'raw' in source ? mime.dataURL(source.raw) : source.url
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime.essence)) return {type: 'image_url', image_url: {url, detail: 'auto'}}
    if (['video/mp4', 'video/mpeg', 'video/mov', 'video/webm'].includes(mime.essence)) return {type: 'video_url', video_url: {url}}
    if (mime.type === 'audio') {
      const format = ({'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
        'audio/aiff': 'aiff', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/mp4': 'm4a'} as Record<string, string>)[mime.essence]
      if (!('raw' in source) || !format) throw new MediaRepresentationError('Audio requires inline bytes in a supported format')
      return {type: 'input_audio', input_audio: {data: source.raw, format}}
    }
    if (mime.essence === 'application/pdf') return {type: 'file', file: {filename: part.filename ?? 'document.pdf', file_data: url}}
    throw new MediaRepresentationError('Unsupported model media type')
  })
}
