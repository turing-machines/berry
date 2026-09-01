import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Tool } from "../world/tool.ts"
import { httpDiagnostic } from "./http-diagnostic.ts"

export class WebSearch implements Tool {
  readonly definition: ToolDefinition = {
    name: "web_search",
    description: "Search the public web.",
    parameters: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"], additionalProperties: false },
  }
  readonly #key: string
  readonly #fetch: typeof globalThis.fetch

  constructor(key: string, fetcher: typeof globalThis.fetch = globalThis.fetch) {
    this.#key = key
    this.#fetch = fetcher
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
    const result = await response.json() as Json
    return [{ kind: "json", value: { ok: true, result } }]
  }
}
