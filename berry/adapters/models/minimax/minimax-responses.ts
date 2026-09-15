import { bareContent, type ToolDefinition } from "../../../model.ts"
import { jsonObject, type Json } from "../../../utils/json.ts"
import { ResponsesDialect } from "../responses/responses-dialect.ts"
import { JsonToolValues } from "../json-tool-values.ts"

/** MiniMax's interleaved thinking envelope, including router-split prefixes.
 * Decode after assembly: delimiters may span parts and surround native calls.
 * Only a leading protocol envelope is hidden; prose and quoted examples remain.
 * https://platform.minimax.io/docs/api-reference/text-openai-api
 * https://github.com/vllm-project/vllm/issues/45687 */
export class MiniMaxResponsesDialect extends ResponsesDialect {
  readonly #values: ReadonlyMap<string, JsonToolValues>
  constructor(tools: readonly ToolDefinition[] = []) {
    super()
    this.#values = new Map(tools.map(tool => [tool.name, new JsonToolValues(tool.parameters, true)]))
  }
  override bind(tools: readonly ToolDefinition[]): ResponsesDialect { return new MiniMaxResponsesDialect(tools) }
  override parameters(tool: ToolDefinition): Readonly<Record<string, Json>> { return this.#values.get(tool.name)?.schema ?? tool.parameters }
  override decode(tool: string, value: Json): Json { return this.#values.has(tool) ? this.#values.get(tool)!.decode(value) : value }
  override encode(tool: string, value: Json): Json { return this.#values.has(tool) ? this.#values.get(tool)!.encode(value) : value }
  override text(output: readonly Json[]): ReadonlyMap<Json, string> {
    const parts = [...super.text(output)]
    // Source notation cannot turn a native thinking prefix into public prose.
    const words = parts.map(([, word]) => bareContent(word))
    const joined = words.join("")
    const items = output.map(value => jsonObject(value, "Responses output item"))
    let cut = 0
    const reasoned = items.some(item => item["type"] === "reasoning")
    const calling = items.some(item => item["type"] === "function_call")
    // The router may move the opening into reasoning, while leaving its tail
    // and standalone closing in text on either side of the tool calls.
    if (reasoned && calling && !/^\s*</.test(joined)) {
      let offset = 0
      for (const word of words) {
        if (/^\s*<\/(?:mm:)?think>\s*$/.test(word) && !joined.slice(0, offset).includes("`")) { cut = offset + word.length; break }
        offset += word.length
      }
      // The router can drop the closing too, leaving only the tail of a thought: it begins mid-sentence beside the
      // calls it was reasoning towards (desktop 2026-09-15: "available.", "is.", "script." stood in the feed as replies).
      if (cut === 0 && !/<\/?(?:mm:)?think>/.test(joined) && /^\s*[a-z]/.test(joined)) cut = joined.length
    }
    for (;;) {
      const boundary = /^\s*<(\/?)(think|mm:think)>/.exec(joined.slice(cut))
      if (!boundary) break
      const start = cut + boundary[0].length
      if (boundary[1] === "/") { cut = start; continue }
      const closing = `</${boundary[2]}>`
      const end = joined.indexOf(closing, start)
      cut = end < 0 ? joined.length : end + closing.length
      if (end < 0) break // Unfinished reasoning is never public speech.
    }
    let offset = 0
    return new Map(parts.map(([part], index) => {
      const word = words[index]!
      const shown = word.slice(Math.max(0, cut - offset))
      offset += word.length
      return [part, shown] as const
    }))
  }
}
