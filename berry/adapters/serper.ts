import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Tool } from "../world/tool.ts"
import { httpDiagnostic } from "./http-diagnostic.ts"

type SearchResult = Readonly<{ title: string; url: string; snippet?: string; date?: string }>

/** THE SEARCH RECEIPT: results as every harness projects them — title, url,
 * snippet, date, in the engine's rank — never the provider's raw answer
 * (knowledge panels, sitelinks, related questions once rode the receipt
 * whole, and a model waded through them for the three links it wanted).
 * The engine's whole answer still stands, once, as an attached payload. */
export class WebSearch implements Tool {
  readonly definition: ToolDefinition = {
    name: "web_search",
    description: "Search the public web. The receipt lists results [{title, url, snippet, date?}] in the engine's rank with their count, an answer box or knowledge panel when the engine shows one, and the engine's whole answer as an attached JSON payload; read a page with web_fetch on its url.",
    parameters: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"], additionalProperties: false },
  }
  readonly #key: string
  readonly #fetch: typeof globalThis.fetch
  readonly #memory: Memory | undefined

  constructor(key: string, fetcher: typeof globalThis.fetch = globalThis.fetch, memory?: Memory) {
    this.#key = key
    this.#fetch = fetcher
    this.#memory = memory
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!CanonicalCodec.isRecord(args) || typeof args["query"] !== "string") throw new Error("web_search.query must be a string")
    if (Object.keys(args).some((key) => !["query", "limit"].includes(key))) throw new Error("web_search has an unknown argument")
    const limit = args["limit"] ?? 10
    if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 20) throw new Error("web_search.limit must be between 1 and 20")
    const response = await this.#fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": this.#key },
      body: JSON.stringify({ q: args["query"], num: limit }),
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) {
      const diagnostic = await httpDiagnostic(response, ["message"])
      throw new Error(`web_search failed with HTTP ${response.status}${diagnostic === undefined ? "" : `: ${diagnostic}`}`)
    }
    const answer = await response.json() as Json
    const results = WebSearch.#results(answer)
    const value: Record<string, Json> = { ok: true, query: args["query"], count: results.length, results: results as unknown as Json }
    const box = WebSearch.#answerBox(answer)
    if (box !== undefined) value["answer"] = box
    const knowledge = WebSearch.#knowledge(answer)
    if (knowledge !== undefined) value["knowledge"] = knowledge
    const raw = this.#memory === undefined
      ? []
      : [{ kind: "block" as const, block: Payload.fromBytes(this.#memory, new TextEncoder().encode(JSON.stringify(answer)), "application/json", "world").descriptor }]
    return [{ kind: "json", value }, ...raw]
  }

  static #results(answer: Json): readonly SearchResult[] {
    const organic = CanonicalCodec.isRecord(answer) ? answer["organic"] : undefined
    if (!Array.isArray(organic)) return []
    const results: SearchResult[] = []
    for (const held of organic) {
      if (!CanonicalCodec.isRecord(held) || typeof held["link"] !== "string") continue
      results.push({
        title: typeof held["title"] === "string" ? held["title"] : held["link"],
        url: held["link"],
        ...(typeof held["snippet"] === "string" ? { snippet: held["snippet"] } : {}),
        ...(typeof held["date"] === "string" ? { date: held["date"] } : {}),
      })
    }
    return results
  }

  static #answerBox(answer: Json): Json | undefined {
    const box = CanonicalCodec.isRecord(answer) ? answer["answerBox"] : undefined
    if (!CanonicalCodec.isRecord(box)) return undefined
    const text = typeof box["answer"] === "string" ? box["answer"] : typeof box["snippet"] === "string" ? box["snippet"] : undefined
    if (text === undefined) return undefined
    return { text, ...(typeof box["title"] === "string" ? { title: box["title"] } : {}), ...(typeof box["link"] === "string" ? { url: box["link"] } : {}) }
  }

  static #knowledge(answer: Json): Json | undefined {
    const panel = CanonicalCodec.isRecord(answer) ? answer["knowledgeGraph"] : undefined
    if (!CanonicalCodec.isRecord(panel) || typeof panel["title"] !== "string") return undefined
    return { title: panel["title"], ...(typeof panel["type"] === "string" ? { type: panel["type"] } : {}), ...(typeof panel["description"] === "string" ? { description: panel["description"] } : {}) }
  }
}
