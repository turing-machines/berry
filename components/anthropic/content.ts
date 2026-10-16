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
    // The Messages API's plain-text document source.
    const text = fileText(part)
    if (text !== undefined) return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: text }, ...(part.filename ? { title: part.filename } : {}) }
    const mime = new MediaType(part.mediaType)
    if (Object.keys(mime.parameters).length) throw new Error(`This Anthropic adapter does not implement MIME parameters for ${mime.essence}; parameters cannot be silently discarded`)
    const type = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(mime.essence) ? 'image'
      : mime.essence === 'application/pdf' ? 'document' : undefined
    if (!type) throw new Error(`Anthropic does not implement input media type ${part.mediaType}`)
    return { type, source: 'url' in part ? { type: 'url', url: part.url }
      : { type: 'base64', media_type: mime.essence, data: part.raw } }
  })
}
