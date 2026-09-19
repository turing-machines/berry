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

/** A page's picture as a card carries it. A share picture of 1200 by 630 weighs 300 KB to 1 MB as a rule, so a bound of
 * 256 KB showed the cards of news sites without their pictures (aiweekly.co's 337 KB, 2026-09-19); nothing here can
 * scale a picture down, so the bound is what such pictures weigh. */
const IMAGE_BYTES = 1024 * 1024
const AT_WORK = 4
const WAITING = 32

/** A small per-machine presentation cache. No cookies, graph writes or third-party client requests. At most four pages
 * are read at once and the rest wait their turn: a message with five links used to show its fifth card bare, the
 * read refused rather than queued. */
export class WebLinkPreviews implements LinkPreviews {
  readonly #http: PublicReader
  readonly #oembed: OEmbedMetadata
  readonly #cache = new Map<string, { expires: number; value: Promise<WireLinkPreview | null> }>()
  #active = 0
  readonly #waiting: (() => void)[] = []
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
    if (this.#active >= AT_WORK && this.#waiting.length >= WAITING) return Promise.resolve(null)
    const value: Promise<WireLinkPreview | null> = this.#turn().then(() => this.#read(url).finally(() => this.#done())).catch(() => null).then(result => {
      if (!result && this.#cache.get(url.href)?.value === value) this.#cache.delete(url.href)
      return result
    })
    this.#cache.delete(url.href)
    while (this.#cache.size >= 32) this.#cache.delete(this.#cache.keys().next().value!)
    this.#cache.set(url.href, { value, expires: Date.now() + 10 * 60_000 })
    return value
  }

  /** A place among the pages being read: at once while there is one, otherwise when a reader hands its place on. */
  #turn(): Promise<void> {
    if (this.#active < AT_WORK) { this.#active++; return Promise.resolve() }
    return new Promise(resolve => this.#waiting.push(resolve))
  }
  #done(): void {
    const next = this.#waiting.shift()
    if (next) next(); else this.#active--
  }

  async #read(url: URL): Promise<WireLinkPreview | null> {
    const signal = AbortSignal.timeout(12_000)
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
        const resource = await this.#http.read(new URL(metadata.image, base), IMAGE_BYTES, signal)
        const type = imageType(resource.bytes)
        if (resource.complete && type && ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(type)) image = dataUrl({ data: resource.bytes, mediaType: type })
      } catch { /* A missing thumbnail does not discard useful page metadata. */ }
    }
    return { url: url.href, site: url.hostname, title: clean(metadata.title, 200) || url.hostname, description: clean(metadata.description, 300), ...(image ? { image } : {}) }
  }
}
