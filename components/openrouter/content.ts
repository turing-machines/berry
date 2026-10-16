import type { Json } from '../../machine/memory/value.ts'
import { modality } from '../../machine/ports/content.ts'
import { fileText, inputText, modelContent } from '../../adapters/models/format.ts'
import { MediaType } from '../../utils/media-type.ts'

export function userContent(input: Json, modalities: readonly string[]): Json {
  const content = modelContent(input)
  if (!content) return inputText(input)
  return content.parts.map(part => {
    if (!modalities.includes(modality(part))) throw new Error(`Model does not accept ${modality(part)} input; select a model whose input_modalities include ${modality(part)}`)
    if ('text' in part) return { type: 'text', text: part.text }
    // Chat Completions has no plain-text file part; a document is delimited text.
    const text = fileText(part)
    if (text !== undefined) return { type: 'text', text: `<document>\n<source>${part.filename ?? 'attachment'}</source>\n<document_content>\n${text}\n</document_content>\n</document>` }
    const mime = new MediaType(part.mediaType)
    if (Object.keys(mime.parameters).length) throw new Error(`This OpenRouter adapter does not implement MIME parameters for ${mime.essence}; parameters cannot be silently discarded`)
    const url = 'url' in part ? part.url : mime.dataURL(part.raw)
    if (mime.type === 'image') return { type: 'image_url', image_url: { url } }
    if (mime.type === 'video') return { type: 'video_url', video_url: { url } }
    if (mime.type === 'audio') {
      const format = ({ 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
        'audio/aiff': 'aiff', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/mp4': 'm4a' } as Record<string, string>)[mime.essence]
      if (!('raw' in part) || !format) throw new Error('OpenRouter audio requires inline bytes and a supported audio format')
      return { type: 'input_audio', input_audio: { data: part.raw, format } }
    }
    if (mime.essence === 'application/pdf') return { type: 'file', file: { filename: part.filename ?? 'document.pdf', file_data: url } }
    throw new Error(`OpenRouter does not implement input media type ${part.mediaType}`)
  })
}
