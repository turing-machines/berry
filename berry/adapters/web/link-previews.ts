import { Parser } from "htmlparser2"
import type { LinkPreviews } from "../../server/link-preview.ts"
import type { WireLinkPreview } from "../../server/wire.ts"
import { imageType, dataUrl } from "../../utils/media.ts"
import type { PublicReader } from "./public-http.ts"
import { OEmbedMetadata, type PreviewMetadata } from "./oembed.ts"

const clean = (value: string, limit: number): string => value.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit)

export function pageMetadata(html: string): { title: string; description: string; image: string } {
  const meta = new Map<string, string>()
  let title = "", inTitle = false
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === "body") { parser.pause(); return }
      if (name === "title") inTitle = true
      const key = (attrs["property"] ?? attrs["name"] ?? "").toLowerCase()
      if (name === "meta" && attrs["content"] && ["og:title", "og:description", "og:image", "twitter:title", "twitter:description", "twitter:image", "description"].includes(key) && !meta.has(key)) meta.set(key, attrs["content"].slice(0, 4096))
    },
    ontext(value) { if (inTitle) title = (title + value).slice(0, 512) },
    onclosetag(name) { if (name === "title") inTitle = false; if (name === "head") parser.pause() },
  }, { decodeEntities: true })
  parser.end(html)
  return { title: clean(meta.get("og:title") ?? meta.get("twitter:title") ?? title, 200),
    description: clean(meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description") ?? "", 300),
    image: meta.get("og:image") ?? meta.get("twitter:image") ?? "" }
}

/** A small per-machine presentation cache. No cookies, graph writes or third-party client requests. */
export class WebLinkPreviews implements LinkPreviews {
  readonly #http: PublicReader
  readonly #oembed: OEmbedMetadata
  readonly #cache = new Map<string, { expires: number; value: Promise<WireLinkPreview | null> }>()
  #active = 0
  constructor(http: PublicReader) { this.#http = http; this.#oembed = new OEmbedMetadata(http) }

  read(raw: string): Promise<WireLinkPreview | null> {
    let url: URL
    try {
      if (raw.length > 2048) return Promise.resolve(null)
      url = new URL(raw)
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return Promise.resolve(null)
      url.hash = ""
    } catch { return Promise.resolve(null) }
    const held = this.#cache.get(url.href)
    if (held && held.expires > Date.now()) return held.value
    if (this.#active >= 4) return Promise.resolve(null)
    this.#active++
    const value = this.#read(url).catch(() => null).then(result => {
      if (!result && this.#cache.get(url.href)?.value === value) this.#cache.delete(url.href)
      return result
    }).finally(() => { this.#active-- })
    this.#cache.delete(url.href)
    while (this.#cache.size >= 32) this.#cache.delete(this.#cache.keys().next().value!)
    this.#cache.set(url.href, { value, expires: Date.now() + 10 * 60_000 })
    return value
  }

  async #read(url: URL): Promise<WireLinkPreview | null> {
    const signal = AbortSignal.timeout(8_000)
    let metadata: PreviewMetadata | undefined
    let base = url.href
    try { metadata = await this.#oembed.read(url, signal) } catch { /* Ordinary page metadata remains a fallback. */ }
    if (!metadata?.title) {
      const page = await this.#http.read(url, 512 * 1024, signal)
      if (page.type !== "text/html" && page.type !== "application/xhtml+xml") return null
      base = page.url
      metadata = pageMetadata(new TextDecoder().decode(page.bytes))
    }
    if (!metadata.title && !metadata.description) return null
    let image: string | undefined
    if (metadata.image) {
      try {
        const resource = await this.#http.read(new URL(metadata.image, base), 256 * 1024, signal)
        const type = imageType(resource.bytes)
        if (resource.complete && type && ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(type)) image = dataUrl({ data: resource.bytes, mediaType: type })
      } catch { /* A missing thumbnail does not discard useful page metadata. */ }
    }
    return { url: url.href, site: url.hostname, title: clean(metadata.title, 200) || url.hostname, description: clean(metadata.description, 300), ...(image ? { image } : {}) }
  }
}
