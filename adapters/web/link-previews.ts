import {WebError, webURL} from '../http/web-url.ts'
import {isObject} from '../../utils/object.ts'
import {cleanText, decodeText, isHTML, mediaType, pageMetadata, challenged, type PageMetadata} from './html.ts'
import {safeLink} from '../http/html.ts'
import {type WebReader} from '../http/client.ts'

import type {LinkPreview} from './link-preview.ts'

// Fetch metadata only. oEmbed HTML never becomes executable client content.
// Thumbnails are fetched by the host, not by the user's browser from a third party.
export class LinkPreviews {
  readonly #http: WebReader
  readonly #cache = new Map<string, {value: LinkPreview; bytes: number}>()
  constructor(http: WebReader) { this.#http = http }

  async read(raw: string, signal: AbortSignal): Promise<LinkPreview> {
    signal.throwIfAborted()
    const url = webURL(raw).href, cached = this.#cache.get(url)
    if (cached && cached.value.expiresAt > Date.now()) {
      this.#cache.delete(url); this.#cache.set(url, cached)
      return cached.value
    }
    const content = await this.#read(url, AbortSignal.any([signal, AbortSignal.timeout(15000)]))
    signal.throwIfAborted()
    const value = {...content, expiresAt: Date.now() + 60000}
    this.#cache.delete(url)
    this.#cache.set(url, {value, bytes: JSON.stringify(value).length})
    let bytes = [...this.#cache.values()].reduce((sum, entry) => sum + entry.bytes, 0)
    for (const [key, entry] of this.#cache) {
      if (this.#cache.size <= 32 && bytes <= 16 * 1048576) break
      this.#cache.delete(key); bytes -= entry.bytes
    }
    return value
  }

  close(): void {this.#cache.clear()}

  async #read(raw: string, signal: AbortSignal): Promise<Omit<LinkPreview, 'expiresAt'>> {
    const url = webURL(raw)
    let metadata: PageMetadata | undefined, base = url.href
    const id = url.hostname === 'youtu.be' ? url.pathname.slice(1)
      : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)
        ? url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|embed|live)\/([^/]+)$/.exec(url.pathname)?.[1] : undefined
    if (id && /^[\w-]{11}$/.test(id)) metadata = await this.#oembed(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`, signal)
    if (!metadata) {
      const page = await this.#http.read(url.href, 8 * 1048576, signal)
      if (page.status !== 200) throw new WebError('preview_unavailable', `Preview unavailable (HTTP ${page.status})`)
      const mime = mediaType(page)
      if (!isHTML(mime.essence)) {
        const title = decodeURIComponent(new URL(page.url).pathname.split('/').at(-1) || url.hostname)
        const file = {url: page.url, site: new URL(page.url).hostname, title, description: mime.essence}
        // A file stays original bytes plus its declared MIME, including charset.
        // The shared viewer owns decoding, truncation and renderer availability.
        // A separate text branch silently lost encodings and cut Markdown syntax.
        return {...file, media: {mediaType: page.headers['content-type'] ?? mime.essence,
          raw: page.bytes.toString('base64'), filename: title}}
      }
      const html = decodeText(page)
      if (challenged(html)) throw new WebError('challenged', 'Page requires a browser challenge')
      base = page.url; metadata = pageMetadata(html, base)
      if (metadata.oembed) {
        const embedded = await this.#oembed(metadata.oembed, signal)
        if (embedded) metadata = {...metadata, title: embedded.title || metadata.title, description: embedded.description || metadata.description, ...(embedded.image ? {image: embedded.image} : {})}
      }
    }
    if (!metadata.title && !metadata.description) throw new WebError('preview_unavailable', 'Page declares no title or description')
    let image: string | undefined
    if (metadata.image) {
      try {
        const picture = await this.#http.read(metadata.image, 1048576, signal)
        const bytes = picture.bytes
        const type = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
          : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
          : /^GIF8[79]a/.test(bytes.subarray(0, 6).toString('ascii')) ? 'image/gif'
          : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : undefined
        if (picture.status === 200 && type) image = `data:${type};base64,${bytes.toString('base64')}`
      } catch { signal.throwIfAborted() /* A failed optional thumbnail does not discard metadata. */ }
    }
    return {url: base, site: new URL(base).hostname, title: metadata.title || url.hostname, description: metadata.description, ...(image ? {image} : {})}
  }

  async #oembed(endpoint: string, signal: AbortSignal): Promise<PageMetadata | undefined> {
    try {
      const response = await this.#http.read(endpoint, 32768, signal)
      if (response.status !== 200 || !['application/json', 'application/json+oembed'].includes(mediaType(response).essence)) return undefined
      const data: unknown = JSON.parse(decodeText(response))
      if (!isObject(data) || !['1.0', 1].includes(data.version as string) || typeof data.title !== 'string') return undefined
      const image = typeof data.thumbnail_url === 'string' ? safeLink(data.thumbnail_url, response.url) : undefined
      return {title: cleanText(data.title, 200), description: typeof data.author_name === 'string' ? cleanText(data.author_name, 300) : '', ...(image ? {image} : {})}
    } catch { signal.throwIfAborted(); return undefined }
  }
}
