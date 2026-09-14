import { isJsonObject } from "../../utils/json.ts"

export type SearchQuery = Readonly<{ query: string; limit: number }>
export type SearchResult = Readonly<{ title: string; url: string; snippet?: string; date?: string }>
export type SearchResponse = Readonly<{ results: readonly SearchResult[]; answer?: Readonly<{ text: string; title?: string; url?: string }> }>

/** Search has one value contract, independently of provider and account transport. */
export interface Search {
  search(query: SearchQuery, operation: string, signal?: AbortSignal): Promise<SearchResponse>
}

export function searchQuery(value: unknown): SearchQuery {
  if (!isJsonObject(value) || Object.keys(value).some(key => !["query", "limit"].includes(key)) || typeof value.query !== "string" || !value.query.trim() || value.query.length > 4096) throw new Error("invalid_search_query")
  const limit = value.limit ?? 10
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new Error("invalid_search_limit")
  return { query: value.query, limit }
}

export function searchResponse(value: unknown, limit: number): SearchResponse {
  if (!isJsonObject(value) || !Array.isArray(value.results) || value.results.length > limit) throw new Error("invalid_search_response")
  const results = value.results.map(item => {
    if (!isJsonObject(item) || typeof item.title !== "string" || typeof item.url !== "string" || !/^https?:\/\//.test(item.url)) throw new Error("invalid_search_result")
    return { title: item.title, url: item.url, ...(typeof item.snippet === "string" ? { snippet: item.snippet } : {}), ...(typeof item.date === "string" ? { date: item.date } : {}) }
  })
  const box = value.answer
  if (box !== undefined && (!isJsonObject(box) || typeof box.text !== "string")) throw new Error("invalid_search_answer")
  return { results, ...(isJsonObject(box) && typeof box.text === "string" ? { answer: { text: box.text, ...(typeof box.title === "string" ? { title: box.title } : {}), ...(typeof box.url === "string" ? { url: box.url } : {}) } } : {}) }
}
