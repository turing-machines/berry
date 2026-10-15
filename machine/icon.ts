import {hasKeys, isObject} from '../utils/object.ts'
import {validateBase64} from '../utils/base64.ts'

// The MCP Icon (specification 2025-11-25): presentation metadata only. Installed
// declarations embed their image bytes as data URIs, so showing an icon never
// contacts a network or reads a file. Clients render it as an image, never as a
// document, so an SVG cannot run script.
export type Icon = Readonly<{src: string; mimeType?: string; sizes?: readonly string[]; theme?: 'light' | 'dark'}>

export const iconLimit = 65536
const text = (bytes: Uint8Array, start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end))
const signatures: Readonly<Record<string, (bytes: Uint8Array) => boolean>> = {
  'image/png': bytes => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte),
  'image/jpeg': bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  'image/webp': bytes => text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 12) === 'WEBP',
  'image/svg+xml': bytes => /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/.test(text(bytes, 0, 4096)),
}
const extensions: Readonly<Record<string, string>> = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml'}

export function isIcons(value: unknown): value is readonly Icon[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 8 && value.every(isIcon)
}

function isIcon(value: unknown): value is Icon {
  if (!isObject(value) || !hasKeys(value, ['src'], ['mimeType', 'sizes', 'theme']) || typeof value.src !== 'string') return false
  const [, type, data] = /^data:(image\/(?:png|jpeg|svg\+xml|webp));base64,(.*)$/.exec(value.src) ?? []
  try {validateBase64(data)} catch {return false}
  return !!type && data.length <= Math.ceil(iconLimit / 3) * 4 && (value.mimeType === undefined || value.mimeType === type)
    && (value.sizes === undefined || Array.isArray(value.sizes) && value.sizes.length > 0 && value.sizes.length <= 8
      && value.sizes.every(size => typeof size === 'string' && /^(?:any|[1-9]\d{0,3}x[1-9]\d{0,3})$/.test(size)))
    && (value.theme === undefined || value.theme === 'light' || value.theme === 'dark')
}

/** The verified image type of one authored icon file: declared or by file name, matching its bytes. */
export function iconType(bytes: Uint8Array, path: string, declared?: string): string {
  const type = declared ?? extensions[/\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '']
  if (!type || !signatures[type]) throw new Error(`Icon ${path} must be a PNG, JPEG, WebP or SVG image`)
  if (bytes.length > iconLimit) throw new Error(`Icon ${path} exceeds ${iconLimit} bytes`)
  if (!signatures[type](bytes)) throw new Error(`Icon ${path} content is not ${type}`)
  return type
}
