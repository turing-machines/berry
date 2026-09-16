import { Parser } from "htmlparser2"
import { decodeUtf8 } from "../../utils/utf8.ts"
import { readResponseBytes } from "../../utils/http.ts"
import { searchResponse, type Search, type SearchQuery, type SearchResponse, type SearchResult } from "../../world/search.ts"

/** The engine that needs no key: DuckDuckGo's HTML face, read as a page. A machine without a Serper key still
 * searches; the results are the page's own list, title, address and snippet, the address unwrapped from the
 * engine's redirect. Fewer facts than a paid API (no dates, no answer box), never no search at all. */
export class DuckDuckGoSearch implements Search {
  readonly #options: Readonly<{ fetch?: typeof globalThis.fetch; timeoutMs: number; maxBytes: number }>
  constructor(options: Readonly<{ fetch?: typeof globalThis.fetch; timeoutMs: number; maxBytes: number }>) {
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0 || !Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("invalid_search_configuration")
    this.#options = options
  }
  async search({ query, limit }: SearchQuery, _operation: string, signal?: AbortSignal): Promise<SearchResponse> {
    const timeout = AbortSignal.timeout(this.#options.timeoutMs)
    const response = await (this.#options.fetch ?? globalThis.fetch)(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      method: "GET", redirect: "error",
      headers: { accept: "text/html", "accept-language": "en", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`search_provider_http_${response.status}`) }
    return searchResponse({ results: parseResults(decodeUtf8(await readResponseBytes(response, this.#options.maxBytes)), limit) }, limit)
  }
}

/** The engine wraps every address in its redirect; the address the page names is the `uddg` query of that wrapper. */
export const unwrapped = (href: string): string | undefined => {
  const value = href.startsWith("//") ? `https:${href}` : href
  let url: URL
  try { url = new URL(value) } catch { return undefined }
  if (/(^|\.)duckduckgo\.com$/.test(url.hostname) && url.pathname.startsWith("/l/")) {
    const target = url.searchParams.get("uddg")
    if (target === null) return undefined
    try { url = new URL(target) } catch { return undefined }
  }
  return /^https?:$/.test(url.protocol) ? url.href : undefined
}

/** The result list of the HTML face: an anchor of class result__a carries the title and the wrapped address, the
 * snippet element of class result__snippet the words beneath it, in document order. */
export const parseResults = (html: string, limit: number): readonly SearchResult[] => {
  const results: SearchResult[] = []
  let current: { url: string; title: string } | undefined
  let capture: "title" | "snippet" | undefined
  let snippet = ""
  let depth = 0
  const classes = (value: string | undefined): readonly string[] => (value ?? "").split(/\s+/)
  const parser = new Parser({
    onopentag(name, attributes) {
      if (capture !== undefined) { depth += 1; return }
      const held = classes(attributes["class"])
      if (name === "a" && held.includes("result__a") && typeof attributes["href"] === "string") {
        const url = unwrapped(attributes["href"])
        if (url === undefined) return
        if (current !== undefined) results.push({ title: current.title.trim() || current.url, url: current.url, ...(snippet.trim() === "" ? {} : { snippet: snippet.trim() }) })
        current = { url, title: "" }
        snippet = ""
        capture = "title"
        depth = 0
      } else if (held.includes("result__snippet") && current !== undefined) { capture = "snippet"; depth = 0 }
    },
    ontext(text) {
      if (capture === "title" && current !== undefined) current.title += text
      else if (capture === "snippet") snippet += text
    },
    onclosetag() {
      if (capture === undefined) return
      if (depth > 0) { depth -= 1; return }
      capture = undefined
    },
  }, { decodeEntities: true })
  parser.write(html)
  parser.end()
  if (current !== undefined) results.push({ title: current.title.trim() || current.url, url: current.url, ...(snippet.trim() === "" ? {} : { snippet: snippet.trim() }) })
  const seen = new Set<string>()
  return results.filter(result => { if (seen.has(result.url)) return false; seen.add(result.url); return true }).slice(0, limit)
    .map(result => Object.freeze(result.snippet === undefined ? { title: result.title, url: result.url } : { title: result.title, url: result.url, snippet: result.snippet.replace(/\s+/g, " ") }))
}
