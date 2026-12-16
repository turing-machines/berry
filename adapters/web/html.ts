import {WebError} from '../http/web-url.ts'
import {Parser} from 'htmlparser2'
import {MediaType} from '../../utils/media-type.ts'
import type {WebHead, WebResponse} from '../http/client.ts'
import {safeLink} from '../http/html.ts'

export const cleanText = (value: string, limit: number): string => value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)

export function mediaType(response: WebHead): MediaType {
  try { return new MediaType(response.headers['content-type'] ?? 'application/octet-stream') }
  catch { throw new WebError('invalid_response', 'The server sent an invalid Content-Type header. Use a direct URL with a valid media type.') }
}

export function decodeText(response: WebResponse): string {
  try { return new TextDecoder(mediaType(response).parameters.charset ?? 'utf-8').decode(response.bytes) }
  catch { throw new WebError('unsupported_encoding', 'Unsupported response text charset') }
}

export const isHTML = (type: string): boolean => ['text/html', 'application/xhtml+xml'].includes(type)

export type PageMetadata = {title: string; description: string; image?: string; oembed?: string}
export function pageMetadata(html: string, base: string): PageMetadata {
  const meta = new Map<string, string>()
  let title = '', inTitle = false, oembed: string | undefined
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === 'body') { parser.pause(); return }
      if (name === 'title') inTitle = true
      const key = (attributes.property ?? attributes.name ?? '').toLowerCase()
      if (name === 'meta' && attributes.content && ['og:title', 'og:description', 'og:image', 'twitter:title', 'twitter:description', 'twitter:image', 'description'].includes(key) && !meta.has(key)) meta.set(key, attributes.content.slice(0, 4096))
      if (name === 'link' && attributes.rel?.split(/\s+/).includes('alternate') && attributes.type === 'application/json+oembed' && attributes.href && !oembed) oembed = safeLink(attributes.href, base)
    },
    ontext(value) { if (inTitle) title = (title + value).slice(0, 512) },
    onclosetag(name) { if (name === 'title') inTitle = false; if (name === 'head') parser.pause() },
  })
  parser.end(html)
  const image = safeLink(meta.get('og:image') ?? meta.get('twitter:image') ?? '', base)
  return {title: cleanText(meta.get('og:title') ?? meta.get('twitter:title') ?? title, 200),
    description: cleanText(meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description') ?? '', 300),
    ...(image && (meta.has('og:image') || meta.has('twitter:image')) ? {image} : {}), ...(oembed ? {oembed} : {})}
}

export function challenged(html: string): boolean {
  return /(?:id=["']challenge-form|id=["']anomaly-modal|class=["']anomaly-modal|<title\b[^>]*>\s*(?:Just a moment\.\.\.|Attention Required! \| Cloudflare|Vercel Security Checkpoint|Verifying your browser(?:\s+[|–—-]\s+[^<>]+)?)\s*<\/title>)/i.test(html)
}
