import type { Json } from '../history/value.ts'

// A2A Part vocabulary, with explicit MIME types for binary content. This is
// a content convention, not a transport or a closed list of media modalities.
export type Part = Readonly<{ text: string }>
  | Readonly<{ mediaType: string; raw: string; filename?: string }>
  | Readonly<{ mediaType: string; url: string; filename?: string }>
export type Content = Readonly<{ parts: readonly Part[] }>

export function readContent(value: Json | undefined): Content | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'parts')) return undefined
  const parts = (value as Record<string, Json>).parts
  if (Object.keys(value).join() !== 'parts' || !Array.isArray(parts) || !parts.length) throw new Error('Invalid content parts')
  for (const part of parts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) throw new Error('Invalid content part')
    if ('text' in part) {
      if (Object.keys(part).join() !== 'text' || typeof part.text !== 'string') throw new Error('Invalid text part')
      continue
    }
    if (typeof part.mediaType !== 'string' || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(part.mediaType)
      || Object.keys(part).some(key => !['mediaType', 'raw', 'url', 'filename'].includes(key))
      || ('raw' in part) === ('url' in part)
      || part.filename !== undefined && (typeof part.filename !== 'string' || !part.filename.trim())) throw new Error('Invalid media part')
    if ('raw' in part) {
      if (typeof part.raw !== 'string' || !part.raw.length
        || part.raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(part.raw)
        || part.raw.endsWith('==') && !/[AQgw]==$/.test(part.raw)
        || !part.raw.endsWith('==') && part.raw.endsWith('=') && !/[AEIMQUYcgkosw048]=$/.test(part.raw)) throw new Error('Invalid base64 media')
    } else {
      if (typeof part.url !== 'string') throw new Error('Invalid media URL')
      const url = new URL(part.url)
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Media URL must use HTTPS without credentials')
    }
  }
  return value as Content
}

export function modality(part: Part): string {
  if ('text' in part) return 'text'
  const type = part.mediaType.split('/')[0]!
  return ['image', 'audio', 'video'].includes(type) ? type : 'file'
}
