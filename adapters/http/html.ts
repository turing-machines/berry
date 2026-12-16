import {convert} from 'html-to-text'
import {webURL} from './web-url.ts'

export function safeLink(raw: string, base?: string): string | undefined {
  try { return webURL(raw, base).href } catch { return undefined }
}

export function readableHTML(html: string, url?: string, maxInputLength = 1048576): string {
  // Decode with a parser, never regex. Active content is neither executed nor
  // printed. Link rendering cannot flood context with embedded base64 payloads.
  return convert(html, {wordwrap: false, limits: {maxInputLength, maxDepth: 128}, selectors: [
    {selector: 'a', options: {pathRewrite: (path: string) => safeLink(path, url) ?? ''}},
    {selector: 'img', options: {pathRewrite: (path: string) => safeLink(path, url) ?? ''}},
    ...['script', 'style', 'noscript', 'svg', 'nav'].map(selector => ({selector, format: 'skip'})),
  ]})
}
