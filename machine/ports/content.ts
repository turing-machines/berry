import { hasKeys, isObject } from '../../utils/object.ts'
import type { Json } from '../memory/value.ts'
import { MediaType } from '../../utils/media-type.ts'
import { validateBase64 } from '../../utils/base64.ts'

// A2A Part vocabulary, with explicit MIME types for binary content. This is
// a content convention, not a transport or a closed list of media modalities.
export type Part = Readonly<{ text: string }>
  | Readonly<{ mediaType: string; raw: string; filename?: string }>
  | Readonly<{ mediaType: string; url: string; filename?: string }>
  | RetainedPart
  | DataPart
export type RetainedPart = Readonly<{mediaType: string; file: Readonly<{$ref: string}>; bytes: number; filename: string}>
// A2A's structured data part: JSON a model reads as JSON text, such as the
// annotation that says where a quoted passage came from. It is content for the
// agent, not something a person's view of the message shows.
export type DataPart = Readonly<{data: Json; mediaType?: string}>
// Inline, linked or retained media: what a person's view shows as an attachment.
export type MediaPart = Exclude<Part, Readonly<{text: string}> | DataPart>
export const isMediaPart = (part: Part): part is MediaPart => !('text' in part) && !('data' in part)
export type Content = Readonly<{ parts: readonly Part[] }>

export function readContent(value: Json | undefined): Content | undefined {
  if (!isObject(value) || !Object.hasOwn(value, 'parts')) return undefined
  const parts = (value as Record<string, Json>).parts
  if (!hasKeys(value, ['parts'])) throw new Error('Invalid content parts: the content envelope permits only "parts". Put text in {text:"..."} parts; keep application fields outside the model content envelope.')
  if (!Array.isArray(parts) || !parts.length) throw new Error('Invalid content parts: expected a nonempty array')
  for (const [index, part] of parts.entries()) {
    const path = `parts[${index}]`
    if (!isObject(part)) throw new Error(`Invalid content part at ${path}: expected {text}, {data, mediaType?} or {mediaType, raw|url, filename?}`)
    if ('text' in part) {
      if (!hasKeys(part, ['text']) || typeof part.text !== 'string') throw new Error(`Invalid text part at ${path}: expected only {text: string}`)
      continue
    }
    if ('data' in part) {
      if (!hasKeys(part, ['data'], ['mediaType'])) throw new Error(`Invalid data part at ${path}: expected only {data, mediaType?}`)
      if (part.mediaType !== undefined) new MediaType(part.mediaType, `${path}.mediaType`)
      continue
    }
    if ('file' in part) {
      if (!hasKeys(part, ['mediaType', 'file', 'bytes', 'filename']) || !isObject(part.file)
        || !hasKeys(part.file, ['$ref']) || typeof part.file.$ref !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(part.file.$ref)
        || !Number.isSafeInteger(part.bytes) || (part.bytes as number) < 0
        || typeof part.filename !== 'string' || !part.filename.trim()) throw new Error(`Invalid retained file part at ${path}`)
      new MediaType(part.mediaType, `${path}.mediaType`)
      continue
    }
    if (Object.keys(part).some(key => !['mediaType', 'raw', 'url', 'filename'].includes(key))
      || ('raw' in part) === ('url' in part)
      || part.filename !== undefined && (typeof part.filename !== 'string' || !part.filename.trim())) throw new Error(`Invalid media part at ${path}: expected mediaType (MIME type) and exactly one of raw (canonical base64) or url (HTTPS), with optional filename; received fields: ${Object.keys(part).join(', ')}`)
    new MediaType(part.mediaType, `${path}.mediaType`)
    if ('raw' in part) validateBase64(part.raw, `${path}.raw`)
    else {
      if (typeof part.url !== 'string') throw new Error('Invalid media URL')
      const url = new URL(part.url)
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Media URL must use HTTPS without credentials')
    }
  }
  return value as Content
}

export function modality(part: Part): string {
  if ('text' in part || 'data' in part) return 'text'
  const type = new MediaType(part.mediaType).type
  return ['image', 'audio', 'video'].includes(type) ? type : 'file'
}
