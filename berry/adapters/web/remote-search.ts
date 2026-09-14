import { readResponseBytes } from "../../utils/http.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import { searchResponse, type Search, type SearchQuery, type SearchResponse } from "../../world/search.ts"

/** The account token is confined to the selected Cloud endpoint; redirects cannot forward it. */
export class RemoteSearch implements Search {
  readonly #endpoint: string
  readonly #token: string | undefined
  readonly #fetch: typeof globalThis.fetch
  constructor(endpoint: string, token: string | undefined, fetch: typeof globalThis.fetch = globalThis.fetch) {
    const url = new URL(endpoint)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error("invalid_search_endpoint")
    this.#endpoint = endpoint
    this.#token = token
    this.#fetch = fetch
  }
  async search(query: SearchQuery, operation: string, signal?: AbortSignal): Promise<SearchResponse> {
    const timeout = AbortSignal.timeout(30_000)
    const response = await this.#fetch(this.#endpoint, {
      method: "POST", redirect: "error",
      headers: { ...(this.#token ? { authorization: `Bearer ${this.#token}` } : {}), "content-type": "application/json", "idempotency-key": operation },
      body: JSON.stringify(query), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`cloud_search_http_${response.status}`) }
    return searchResponse(parseJson(new TextDecoder("utf-8", { fatal: true }).decode(await readResponseBytes(response, 1_048_576))), query.limit)
  }
}
