import type { Json } from '../../machine/history/value.ts'
import { readContent, modality } from '../../machine/ports/content.ts'
import { inputText } from '../models/format.ts'

export function userContent(input: Json | undefined, modalities: readonly string[]): Json {
  const content = readContent(input)
  if (!content) return inputText(input)
  return content.parts.map(part => {
    if (!modalities.includes(modality(part))) throw new Error(`Model does not accept ${modality(part)} input`)
    if ('text' in part) return { type: 'text', text: part.text }
    const url = 'url' in part ? part.url : `data:${part.mediaType};base64,${part.raw}`
    if (part.mediaType.startsWith('image/')) return { type: 'image_url', image_url: { url } }
    if (part.mediaType.startsWith('video/')) return { type: 'video_url', video_url: { url } }
    if (part.mediaType.startsWith('audio/')) {
      const format = ({ 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
        'audio/aiff': 'aiff', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/mp4': 'm4a' } as Record<string, string>)[part.mediaType]
      if (!('raw' in part) || !format) throw new Error('OpenRouter audio requires inline bytes and a supported audio format')
      return { type: 'input_audio', input_audio: { data: part.raw, format } }
    }
    if (part.mediaType === 'application/pdf') return { type: 'file', file: { filename: part.filename ?? 'document.pdf', file_data: url } }
    throw new Error(`OpenRouter does not implement input media type ${part.mediaType}`)
  })
}
