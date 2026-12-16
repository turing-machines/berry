import {hasKeys, isObject} from '../../utils/object.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {FilePart} from '../../runtime/memory/file.ts'
import {isReference} from '../../runtime/memory/reference.ts'
import {MediaType} from '../../utils/media-type.ts'
import {validateBase64} from '../../utils/base64.ts'

// A2A Part vocabulary, with explicit MIME types for binary content. This is
// a content convention, not a transport or a closed list of media modalities.
// Every part may carry A2A metadata: data about the part, such as where it
// came from, never part of its content.
export type Metadata = Readonly<Record<string, Value>>
type Described = Readonly<{metadata?: Metadata}>
export type TextPart = Readonly<{ text: string }> & Described
export type Part = TextPart
  | Readonly<{ mediaType: string; raw: string; filename?: string }> & Described
  | Readonly<{ mediaType: string; url: string; filename?: string }> & Described
  | RetainedPart
  | DataPart
export type RetainedPart = FilePart & Described
// A2A's structured data part: JSON a model reads as JSON text. It is content
// for the agent, not something a person's view of the message shows.
export type DataPart = Readonly<{data: Value; mediaType?: string}> & Described
// Inline, linked or retained media: what a person's view shows as an attachment.
export type MediaPart = Exclude<Part, TextPart | DataPart>
export const isMediaPart = (part: Part): part is MediaPart => !('text' in part) && !('data' in part)
export type Content = Readonly<{ parts: readonly Part[] }>

export function readContent(value: Value | undefined): Content | undefined {
  if (!isObject(value) || !Object.hasOwn(value, 'parts')) return undefined
  const parts = (value as Record<string, Value>).parts
  if (!hasKeys(value, ['parts'])) throw new Error('Invalid content parts: the content envelope permits only "parts". Put text in {text:"..."} parts; keep application fields outside the model content envelope.')
  if (!Array.isArray(parts) || !parts.length) throw new Error('Invalid content parts: expected a nonempty array')
  for (const [index, part] of parts.entries()) readPart(part, 'parts[' + index + ']')
  return value as Content
}

// Providers and renderers validate the same passive wire values before interpreting them.
export function readPart(part: Value, path = 'part'): Part {
  if (!isObject(part)) throw new Error(`Invalid content part at ${path}: expected {text}, {data, mediaType?} or {mediaType, raw|url, filename?}, each with optional metadata`)
  if (part.metadata !== undefined && !isObject(part.metadata)) throw new Error('Invalid part metadata at ' + path)
  if ('text' in part) {
    if (!hasKeys(part, ['text'], ['metadata']) || typeof part.text !== 'string') throw new Error(`Invalid text part at ${path}: expected only {text: string, metadata?}`)
    return part as Part
  }
  if ('data' in part) {
    if (!hasKeys(part, ['data'], ['mediaType', 'metadata'])) throw new Error(`Invalid data part at ${path}: expected only {data, mediaType?, metadata?}`)
    if (part.mediaType !== undefined) new MediaType(part.mediaType, `${path}.mediaType`)
    return part as Part
  }
  if ('file' in part) {
    if (!hasKeys(part, ['mediaType', 'file', 'bytes', 'filename'], ['metadata']) || !isReference(part.file)
      || !Number.isSafeInteger(part.bytes) || (part.bytes as number) < 0
      || typeof part.filename !== 'string' || !part.filename.trim()) throw new Error(`Invalid retained file part at ${path}`)
    new MediaType(part.mediaType, `${path}.mediaType`)
    return part as Part
  }
  if (Object.keys(part).some(key => !['mediaType', 'raw', 'url', 'filename', 'metadata'].includes(key))
    || ('raw' in part) === ('url' in part)
    || part.filename !== undefined && (typeof part.filename !== 'string' || !part.filename.trim())) throw new Error(`Invalid media part at ${path}: expected mediaType (MIME type) and exactly one of raw (canonical base64) or url (HTTPS), with optional filename and metadata; received fields: ${Object.keys(part).join(', ')}`)
  new MediaType(part.mediaType, `${path}.mediaType`)
  if ('raw' in part) validateBase64(part.raw, `${path}.raw`)
  else {
    if (typeof part.url !== 'string') throw new Error('Invalid media URL')
    const url = new URL(part.url)
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Media URL must use HTTPS without credentials')
  }
  return part as Part
}

// What a message says as one text: its text, and the names of its files, as a
// router reads it and a card quotes it.
export const textOf = (content: Value): string => typeof content === 'string' ? content
  : isObject(content) && Array.isArray(content.parts) ? content.parts.map(part => isObject(part)
    ? typeof part.text === 'string' ? part.text : 'data' in part ? '' : `[${typeof part.filename === 'string' ? part.filename : String(part.mediaType ?? 'file')}]` : '').filter(Boolean).join('\n')
  : JSON.stringify(content)

export function modality(part: Part): string {
  if ('text' in part || 'data' in part) return 'text'
  return mediaModality(new MediaType(part.mediaType))
}

// Generation and client admission use the same modality for a parsed MIME type.
export function mediaModality(mime: MediaType): string {
  return ['image', 'audio', 'video'].includes(mime.type) ? mime.type : 'file'
}
