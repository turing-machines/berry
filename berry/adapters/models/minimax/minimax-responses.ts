import { bareContent } from "../../../model.ts"
import { jsonObject, type Json } from "../../../utils/json.ts"
import { ResponsesDialect } from "../responses/responses-dialect.ts"

/** MiniMax's interleaved thinking envelope, including router-split prefixes.
 * Decode after assembly: delimiters may span parts and surround native calls.
 * Only a leading protocol envelope is hidden; prose and quoted examples remain.
 * https://platform.minimax.io/docs/api-reference/text-openai-api
 * https://github.com/vllm-project/vllm/issues/45687 */
export class MiniMaxResponsesDialect extends ResponsesDialect {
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
