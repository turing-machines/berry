import {MediaType} from '../../../utils/media-type.ts'
import type {Part} from '../../../machine/ports/content.ts'

type FilePart = Exclude<Part, {text: string}>
export const attachmentLimit = 100 * 1024 * 1024
export const attachmentLimitMessage = 'Attachments can total up to 100 MiB per message. Remove a file or choose smaller files.'
// Preserve native small-media delivery within the existing JSON/draft allowance.
const inlineAttachmentLimit = 3 * 1024 * 1024
// A small file, beside the inline bytes a message already carries, travels in
// the message itself; a large one or a video is retained first.
export const inlined = (file: Blob, inline = 0): boolean => file.size + inline <= inlineAttachmentLimit && !file.type.startsWith('video/')
export const attachmentBytes = (part: Part): number => 'file' in part ? part.bytes : 'raw' in part
  ? Math.max(0, Math.floor(part.raw.length * 3 / 4) - (part.raw.endsWith('==') ? 2 : part.raw.endsWith('=') ? 1 : 0)) : 0
export function attachmentAllowance(parts: readonly Part[], additional = 0): number {
  const remaining = attachmentLimit - parts.reduce((size, part) => size + attachmentBytes(part), additional)
  if (remaining < 0) throw new Error(attachmentLimitMessage)
  return remaining
}

export async function inlineAttachment(file: Blob, filename: string): Promise<Part> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return {mediaType: file.type || 'application/octet-stream', filename, raw: btoa(binary)}
}
const kinds = {
  pdf: {label: 'PDF', icon: 'document-text-outline'},
  document: {label: 'Document', icon: 'document-text-outline'},
  spreadsheet: {label: 'Spreadsheet', icon: 'grid-outline'},
  presentation: {label: 'Presentation', icon: 'easel-outline'},
  archive: {label: 'Archive', icon: 'file-tray-full-outline'},
  code: {label: 'Code', icon: 'code-slash-outline'},
  text: {label: 'Text', icon: 'reader-outline'},
  image: {label: 'Image', icon: 'image-outline'},
  audio: {label: 'Audio', icon: 'musical-note-outline'},
  video: {label: 'Video', icon: 'videocam-outline'},
  file: {label: 'File', icon: 'document-outline'},
} as const
const extensions: Record<string, keyof typeof kinds> = {
  pdf: 'pdf', doc: 'document', docx: 'document', odt: 'document', rtf: 'document', pages: 'document',
  xls: 'spreadsheet', xlsx: 'spreadsheet', csv: 'spreadsheet', ods: 'spreadsheet', numbers: 'spreadsheet',
  ppt: 'presentation', pptx: 'presentation', odp: 'presentation', key: 'presentation',
  zip: 'archive', gz: 'archive', tar: 'archive', '7z': 'archive', rar: 'archive', bz2: 'archive', xz: 'archive',
  js: 'code', jsx: 'code', ts: 'code', tsx: 'code', py: 'code', rb: 'code', rs: 'code', go: 'code', java: 'code',
  c: 'code', cpp: 'code', h: 'code', cs: 'code', sh: 'code', json: 'code', yaml: 'code', yml: 'code', html: 'code', css: 'code', xml: 'code', sql: 'code',
  txt: 'text', md: 'text', log: 'text',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', heic: 'image',
  mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', flac: 'audio',
  mp4: 'video', mov: 'video', webm: 'video', avi: 'video', mkv: 'video',
}
export function attachmentInfo(part: FilePart) {
  const mime = new MediaType(part.mediaType), extension = part.filename?.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase()
  // The extension is a display hint only. Preview and download keep the original
  // media type and bytes; a filename never grants executable content a preview.
  const kind = mime.essence === 'application/pdf' ? 'pdf'
    : mime.type === 'image' || mime.type === 'audio' || mime.type === 'video' ? mime.type
    : extension && Object.hasOwn(extensions, extension) ? extensions[extension]!
    : /spreadsheet|excel|csv/.test(mime.essence) ? 'spreadsheet'
    : /presentation|powerpoint/.test(mime.essence) ? 'presentation'
    : /word|opendocument.text|rtf/.test(mime.essence) ? 'document'
    : /zip|compressed|x-tar/.test(mime.essence) ? 'archive'
    : /json|xml|javascript/.test(mime.essence) ? 'code'
    : mime.type === 'text' ? 'text' : 'file'
  const size = 'url' in part ? undefined : attachmentBytes(part)
  const formatted = size === undefined ? undefined : size < 1024 ? `${size} B`
    : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
  const type = extension && (kind === 'file' || extensions[extension] === kind) ? extension.toUpperCase() : kinds[kind].label
  return {...kinds[kind], name: part.filename || `${kinds[kind].label} attachment`, type, size,
    details: [type, formatted].filter(Boolean).join(' · ')}
}
