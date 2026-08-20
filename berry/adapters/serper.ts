import type { Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Handler } from "../processor/instructions.ts"
import { failure, spelledOf } from "../processor/instructions.ts"
import { logOf } from "../infra/log.ts"
import type { ToolWire } from "../processor/instructions.ts"

const log = logOf("wire")

/**
 * The Serper adapter: web search as a user tool. Serper's documented
 * interface IS its REST endpoint — the handler reads the query charitably
 * (a bare string is the query), executes at the privileged layer (§4) and
 * returns the top results as one json part. Faults teach at the point of
 * failure; the key is seated at composition, never read ambiently.
 */
/** The instrument's wire, resident with its handler — control rides the
 * code, never the partition (the ring is content, writable by programs). */
export const WEB_SEARCH_WIRE: ToolWire = {
  "name": "web-search",
  "description": "Search the web. Returns the top results as { results: [{ title, link, snippet }] }. Use it when the answer needs current or external facts.",
  "parameters": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "description": "the search query"
      }
    },
    "required": [
      "query"
    ]
  }
}

export const serperSearch = (seat: Readonly<{ key: string; budgetMs?: number; fetcher?: typeof globalThis.fetch }>): Handler => {
  const fetcher = seat.fetcher ?? globalThis.fetch
  const budgetMs = seat.budgetMs ?? 30_000
  return async ({ args }) => {
    const query = spelledOf(args, "query")
    if (query === undefined) {
      return failure("search_query_missing", { expected: 'call web-search with { query: "…" }' })
    }
    const started = Date.now()
    // bounded like every trap: a hung wire would wedge the step forever
    let response: Response
    let text: string
    try {
      response = await fetcher("https://google.serper.dev/search", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": seat.key },
        body: JSON.stringify({ q: query }),
        signal: AbortSignal.timeout(budgetMs),
      })
      text = await response.text()
    } catch (error) {
      log.fault("search_failed", { ms: Date.now() - started })
      return failure("search_failed", {
        observed: String(error instanceof Error ? error.message : error).slice(0, 200),
        hint: "the search wire refused or outlived its budget; retry or rephrase",
      })
    }
    if (!response.ok) {
      log.fault("search_failed", { status: response.status, ms: Date.now() - started })
      return failure("search_failed", { status: response.status, hint: "the search wire refused; retry or rephrase" })
    }
    let payload: Json
    try {
      payload = JSON.parse(text) as Json
    } catch {
      return failure("search_failed", { hint: "the search wire answered non-JSON" })
    }
    const organic = isJsonRecord(payload) ? payload["organic"] : undefined
    const results = (Array.isArray(organic) ? organic : []).slice(0, 5).map((held) => {
      const row = isJsonRecord(held) ? held : {}
      return { title: row["title"] ?? null, link: row["link"] ?? null, snippet: row["snippet"] ?? null }
    })
    log.info("search", { ms: Date.now() - started, results: results.length })
    return { content: [{ kind: "json", value: { results } }] }
  }
}
