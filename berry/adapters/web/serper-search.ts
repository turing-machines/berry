import { decodeUtf8 } from "../../utils/utf8.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import { isJsonObject, type Json } from "../../utils/json.ts"
import { readResponseBytes } from "../../utils/http.ts"
import { searchResponse, type Search, type SearchQuery, type SearchResponse, type SearchResult } from "./search.ts"

export class SerperSearch implements Search {
  readonly #options: Readonly<{ key: string; fetch?: typeof globalThis.fetch; timeoutMs: number; maxBytes: number }>
  constructor(options: Readonly<{ key: string; fetch?: typeof globalThis.fetch; timeoutMs: number; maxBytes: number }>) {
    if (!options.key.trim() || !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0 || !Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("invalid_search_configuration")
    this.#options = options
  }
  async search({ query, limit }: SearchQuery, operation: string, signal?: AbortSignal): Promise<SearchResponse> {
    const timeout = AbortSignal.timeout(this.#options.timeoutMs)
    const response = await (this.#options.fetch ?? globalThis.fetch)("https://google.serper.dev/search", {
      method: "POST", redirect: "error",
      headers: { "content-type": "application/json", "x-api-key": this.#options.key, "x-idempotency-key": operation },
      body: JSON.stringify({ q: query, num: limit }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`search_provider_http_${response.status}`) }
    const body: unknown = parseJson(decodeUtf8(await readResponseBytes(response, this.#options.maxBytes)))
    if (!isJsonObject(body) || !Array.isArray(body.organic)) throw new Error("invalid_search_provider_response")
    const organic = body["organic"]
    const results: SearchResult[] = []
    if (Array.isArray(organic)) {
      for (const held of organic) {
        if (!isJsonObject(held) || typeof held["link"] !== "string") continue
        results.push(Object.freeze({
          title: typeof held["title"] === "string" ? held["title"] : held["link"],
          url: held["link"],
          ...(typeof held["snippet"] === "string" ? { snippet: held["snippet"] } : {}),
          ...(typeof held["date"] === "string" ? { date: held["date"] } : {}),
        }))
        if (results.length === limit) break
      }
    }
    const value: Record<string, Json> = { results }
    const box = body["answerBox"]
    if (isJsonObject(box)) {
      const text = typeof box["answer"] === "string" ? box["answer"] : typeof box["snippet"] === "string" ? box["snippet"] : undefined
      if (text !== undefined) value["answer"] = { text, ...(typeof box["title"] === "string" ? { title: box["title"] } : {}), ...(typeof box["link"] === "string" ? { url: box["link"] } : {}) }
    }
    return searchResponse(value, limit)
  }
}
