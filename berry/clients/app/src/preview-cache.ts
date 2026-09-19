import type { WireLinkPreview } from "../../../server/wire.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import type { TextStorage } from "./text-storage.ts"

export interface PreviewLoader {
  readonly ready: Promise<void>
  peek(url: string): WireLinkPreview | null
  read(url: string): Promise<WireLinkPreview | null>
}

const DAY = 24 * 60 * 60_000
const MAX_ENTRIES = 64
const MAX_CHARACTERS = 12 * 1024 * 1024
/** The kept cards' format. It is 2 since the machine carries a page's picture up to 1 MB: a card kept from the older
 * bound stands without its picture for a day, so the older cards are let go once. */
const VERSION = 2
type Entry = Readonly<{ url: string; updated: number; preview: WireLinkPreview }>

function key(raw: string): string | null {
  if (raw.length > 2048) return null
  try {
    const url = new URL(raw)
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null
    url.hash = ""
    return url.href
  } catch { return null }
}

function preview(value: unknown, url: string): value is WireLinkPreview {
  if (!value || typeof value !== "object") return false
  const item = value as WireLinkPreview
  return item.url === url && typeof item.site === "string" && item.site.length <= 253
    && typeof item.title === "string" && item.title.length <= 200
    && typeof item.description === "string" && item.description.length <= 300
    && (item.image === undefined || (typeof item.image === "string" && item.image.length <= 1_400_000
      && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(item.image)))
}

/** Anonymous presentation bytes belong to Glass, independently of runtime ports or sessions. */
export class PreviewCache {
  readonly ready: Promise<void>
  readonly #storage: TextStorage
  readonly #now: () => number
  readonly #entries = new Map<string, { entry: Entry; size: number }>()
  readonly #pending = new Map<string, Promise<WireLinkPreview | null>>()
  #characters = 0
  #generation = 0
  #writes: Promise<void> = Promise.resolve()

  constructor(storage: TextStorage, now: () => number) {
    this.#storage = storage
    this.#now = now
    this.ready = this.#restore()
  }

  peek(raw: string): WireLinkPreview | null {
    const url = key(raw)
    const held = url === null ? undefined : this.#entries.get(url)
    if (!held || this.#now() - held.entry.updated > 30 * DAY) return null
    this.#entries.delete(url!)
    this.#entries.set(url!, held)
    return held.entry.preview
  }

  async read(raw: string, fetch: (url: string) => Promise<unknown>): Promise<WireLinkPreview | null> {
    const generation = this.#generation
    await this.ready
    const url = key(raw)
    if (url === null || generation !== this.#generation) return null
    const held = this.peek(url)
    if (held && this.#now() - this.#entries.get(url)!.entry.updated < DAY) return held
    const pending = this.#pending.get(url)
    if (pending) return pending
    const request = Promise.resolve().then(() => fetch(url)).catch(() => null).then(value => {
      if (generation !== this.#generation) return null
      if (!preview(value, url)) return held
      this.#put({ url, updated: this.#now(), preview: value })
      void this.#save()
      return value
    }).finally(() => { if (this.#pending.get(url) === request) this.#pending.delete(url) })
    this.#pending.set(url, request)
    return request
  }

  async clear(): Promise<void> {
    this.#generation++
    this.#entries.clear()
    this.#pending.clear()
    this.#characters = 0
    await this.ready
    await this.#save()
  }

  async #restore(): Promise<void> {
    const generation = this.#generation
    try {
      const text = await this.#storage.read()
      if (generation !== this.#generation || !text || text.length > MAX_CHARACTERS) return
      const value = parseJson(text) as { version?: unknown; entries?: unknown }
      if (value?.version !== VERSION || !Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES) return
      for (const entry of value.entries as Entry[]) {
        if (!entry || typeof entry.url !== "string" || key(entry.url) !== entry.url
          || !Number.isFinite(entry.updated) || entry.updated > this.#now() || this.#now() - entry.updated > 30 * DAY
          || !preview(entry.preview, entry.url)) continue
        this.#put(entry)
      }
    } catch { /* Unavailable or damaged caches never prevent opening the workspace. */ }
  }

  #put(entry: Entry): void {
    const { url, title, description, site, image } = entry.preview
    entry = { url: entry.url, updated: entry.updated, preview: { url, title, description, site, ...(image === undefined ? {} : { image }) } }
    this.#characters -= this.#entries.get(entry.url)?.size ?? 0
    this.#entries.delete(entry.url)
    const size = JSON.stringify(entry).length + 1
    this.#entries.set(entry.url, { entry, size })
    this.#characters += size
    while (this.#entries.size > MAX_ENTRIES || this.#characters + 64 > MAX_CHARACTERS) {
      const first = this.#entries.keys().next().value!
      this.#characters -= this.#entries.get(first)!.size
      this.#entries.delete(first)
    }
  }

  #save(): Promise<void> {
    // Serialize writes so an older completion cannot resurrect data after reset.
    this.#writes = this.#writes.then(() => this.#storage.write(JSON.stringify({ version: VERSION, entries: [...this.#entries.values()].map(value => value.entry) }))).catch(() => {})
    return this.#writes
  }
}
