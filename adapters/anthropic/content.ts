import type { Json } from '../../machine/history/value.ts'
import { readContent, modality } from '../../machine/ports/content.ts'
import { inputText } from '../models/format.ts'

export function userContent(input: Json | undefined, modalities: readonly string[]): Json {
  const content = readContent(input)
  if (!content) return inputText(input)
  return content.parts.map(part => {
    if (!modalities.includes(modality(part))) throw new Error(`Model does not accept ${modality(part)} input`)
    if ('text' in part) return { type: 'text', text: part.text }
    const type = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(part.mediaType) ? 'image'
      : part.mediaType === 'application/pdf' ? 'document' : undefined
    if (!type) throw new Error(`Anthropic does not implement input media type ${part.mediaType}`)
    return { type, source: 'url' in part ? { type: 'url', url: part.url }
      : { type: 'base64', media_type: part.mediaType, data: part.raw } }
  })
}
