import type { Json } from "../tape/hash.ts"
import type { Service } from "../machine/instructions.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("wire")

/**
 * The Serper adapter: web search as a user tool. Serper's documented
 * interface IS its REST endpoint — the service reads the query charitably
 * (a bare string is the query), executes at the privileged layer (§4) and
 * returns the top results as one json part. Faults teach at the point of
 * failure; the key is seated at composition, never read ambiently.
 */
export const serperSearch = (seat: Readonly<{ key: string; fetcher?: typeof globalThis.fetch }>): Service => {
  const fetcher = seat.fetcher ?? globalThis.fetch
  return async ({ args }) => {
    const query =
      typeof args === "string"
        ? args
        : typeof args === "object" && args !== null && !Array.isArray(args) && typeof (args as { query?: unknown }).query === "string"
          ? ((args as { query: string }).query as string)
          : undefined
    if (query === undefined || query === "") {
      return { content: [{ kind: "json", value: { fault: "search_query_missing", expected: 'call web-search with { query: "…" }' } }] }
    }
    const started = Date.now()
    const response = await fetcher("https://google.serper.dev/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": seat.key },
      body: JSON.stringify({ q: query }),
    })
    const text = await response.text()
    if (!response.ok) {
      log.fault("search_failed", { status: response.status, ms: Date.now() - started })
      return {
        content: [
          { kind: "json", value: { fault: "search_failed", status: response.status, hint: "the search wire refused; retry or rephrase" } },
        ],
      }
    }
    let payload: Json
    try {
      payload = JSON.parse(text) as Json
    } catch {
      return { content: [{ kind: "json", value: { fault: "search_failed", hint: "the search wire answered non-JSON" } }] }
    }
    const organic =
      typeof payload === "object" && payload !== null && !Array.isArray(payload)
        ? ((payload as { organic?: unknown }).organic as readonly Json[] | undefined)
        : undefined
    const results = (organic ?? []).slice(0, 5).map((held) => {
      const row = typeof held === "object" && held !== null && !Array.isArray(held) ? (held as { [key: string]: Json }) : {}
      return { title: row["title"] ?? null, link: row["link"] ?? null, snippet: row["snippet"] ?? null }
    })
    log.info("search", { ms: Date.now() - started, results: results.length })
    return { content: [{ kind: "json", value: { results } }] }
  }
}
