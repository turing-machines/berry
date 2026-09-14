import { encodeJson } from "../../utils/json.ts"
import type { Address } from "../../memory/address.ts"
import type { Memory } from "../../memory/memory.ts"
import { argumentObject, type Tool, type ToolInvocation } from "../../processor/invocation.ts"
import type { ToolDefinition } from "../../model.ts"
import { requestId } from "../../processor/record.ts"
import { searchQuery, type Search } from "./search.ts"

/** The tool's definition, the Block a descriptor names to hold it, whether or not a key lets the composition run it. */
export const WEB_SEARCH_DEFINITION: ToolDefinition = Object.freeze({
  name: "web_search",
  description: "Search the public web. The returned immutable JSON value is {results, answer?}: results holds ranked results (limit of them, default 10, at most 20) with title, url, and optional snippet and date, and is empty when nothing matched; answer is {text, title?, url?} when the engine offers one.",
  parameters: { type: "object", required: ["query"], additionalProperties: false, properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } } },
})

export class WebSearch implements Tool {
  readonly definition = WEB_SEARCH_DEFINITION
  readonly #search: Search
  constructor(search: Search) { this.#search = search }
  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const query = searchQuery(argumentObject(memory, invocation.argument, this.definition))
    return memory.append(encodeJson(await this.#search.search(query, requestId(invocation.request, invocation.slot), signal)), [])
  }
}
