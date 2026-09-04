import type { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeArgument, encodeArgument, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { encodeJson, isJsonObject, type Json } from "../processor/json.ts"
import type { Context, ToolDefinition } from "../processor/model.ts"
import { requestId } from "../processor/record.ts"
import { readResponseBytes } from "./http-response.ts"

type SearchResult = Readonly<{ title: string; url: string; snippet?: string; date?: string }>

export type WebSearchOptions = Readonly<{
  key: string
  fetch?: typeof globalThis.fetch
  timeoutMs: number
  maxBytes: number
}>

const searchArguments = (args: Readonly<Record<string, Json>>): Readonly<{ query: string; limit: number }> => {
  exactArguments(args, ["query"], ["limit"])
  const query = args["query"]
  if (typeof query !== "string" || query === "") throw new Error("web_search.query must be a non-empty string")
  const limit = args["limit"] ?? 10
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 20) throw new Error("web_search.limit must be an integer from 1 through 20")
  return Object.freeze({ query, limit: limit as number })
}

export class WebSearch implements Tool {
  readonly definition: ToolDefinition = {
    name: "web_search",
    description: "Search the public web. The returned immutable JSON value contains ranked results with title, url, and optional snippet and date.",
    parameters: { type: "object", required: ["query"], additionalProperties: false, properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } } },
  }
  readonly #key: string
  readonly #fetch: typeof globalThis.fetch
  readonly #timeoutMs: number
  readonly #maxBytes: number

  constructor(options: WebSearchOptions) {
    if (options.key === "") throw new Error("web_search key must be non-empty")
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("web_search timeout must be a positive integer")
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("web_search byte limit must be a positive integer")
    this.#key = options.key
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#timeoutMs = options.timeoutMs
    this.#maxBytes = options.maxBytes
  }

  encode(memory: Memory, _context: Context, args: Readonly<Record<string, Json>>): Address {
    searchArguments(args)
    return encodeArgument(memory, args)
  }

  project(argument: Block): Readonly<Record<string, Json>> {
    const args = decodeArgument(argument, "web_search")
    searchArguments(args)
    return args
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const argument = memory.get(invocation.argument)
    if (argument === undefined) throw new Error("web_search argument does not stand")
    const { query, limit } = searchArguments(decodeArgument(argument, "web_search"))
    const timeout = AbortSignal.timeout(this.#timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const response = await this.#fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": this.#key, "x-idempotency-key": requestId(invocation.request, invocation.slot) },
      body: JSON.stringify({ q: query, num: limit }),
      signal: combined,
    })
    const bytes = await readResponseBytes(response, this.#maxBytes)
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    if (!response.ok) throw new Error(`web_search HTTP ${response.status}: ${text.length <= 512 ? text : `${text.slice(0, 512)}…`}`)
    let body: unknown
    try { body = JSON.parse(text) } catch { throw new Error("web_search response is not JSON") }
    if (!isJsonObject(body)) throw new Error("web_search response is not an object")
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
    return memory.append(encodeJson(value), [])
  }
}
