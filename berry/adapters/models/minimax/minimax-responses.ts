import { bareContent, type ToolDefinition } from "../../../model.ts"
import { isJsonObject, jsonObject, type Json } from "../../../utils/json.ts"
import { ResponsesDialect } from "../responses/responses-dialect.ts"
import { JsonToolValues } from "../json-tool-values.ts"

/** The router files the reply's first token under reasoning when the model's closing tag rides in that token: the
 * reasoning ends with a sentence and, glued to its full stop, the head of the reply, and the visible words begin
 * mid-word (desktop 2026-09-16, the Cloud's receipts: "…any tool calls.Hel" + "lo! How can I help?", "…directly by
 * URL.You" + "Tube is loaded", "…no tools needed.Hello" + "! How can I help?", in whatever script the reply is written). A sentence end glued to a capitalized
 * fragment is never prose; it is the reply's head, and the words get it back wherever they begin, at a letter or at
 * the punctuation that followed the token. A code, capitals and digits together, is a head as well (catalog eval
 * 2026-09-16: "…with that content directly.58F" + "0A7C6", the nonce read back cut to five characters), while a
 * number alone after a full stop is a decimal the reasoning wrote. A fragment after a space ("…what tools are" +
 * "available.") is the model's own boundary and stays where it is. */
const misfiled = (reasoning: string): string | undefined => /[.!?:\n](\p{Lu}\p{L}{0,31}|(?=[\p{Lu}\p{N}]*\p{N})(?=[\p{Lu}\p{N}]*\p{Lu})[\p{Lu}\p{N}]{1,32})$/u.exec(reasoning)?.[1]
  // The head of a JSON value misfiled the same way: the reasoning ends with the opening brace and the start of the
  // first key, the reply begins with the key's rest (WebArena 2026-09-16: `{"task` in the reasoning, `_type":"MUTATE",…}`
  // in the reply, refused three times as no JSON value).
  ?? /(\{"[A-Za-z_]{0,32})$/.exec(reasoning)?.[1]
  // The opening of a Markdown link misfiled the same way: the reasoning ends with the bracket and the head of the
  // link's words, the reply begins with their rest (desktop 2026-09-17: "…Let me submit.[Star" + "Craft commentary on
  // Shawuga](recording:sha256:…)", the summary's link never rendered). A bare bracket stays where it is: it opens
  // the router's own label, not words.
  ?? /[.!?:\n](\[[\p{Lu}\p{N}][^\n\]]{0,31})$/u.exec(reasoning)?.[1]
  // A code fence can be that first token too: the router filed "```" under
  // reasoning and began the public form at "card\n" (gen UI evaluation, 2026-09-21).
  ?? /[.!?:\n]((?:`{3,}|~{3,})[A-Za-z0-9_-]{0,32})$/.exec(reasoning)?.[1]

/** The router's own tool-call markup, seen inside a call's arguments when its parse of the model's native call went
 * wrong (WebArena 62, 2026-09-16: `{"index":197,"request-headers]<]minimax[":"[</request-headers>"}`; a whole call
 * garbled into reasoning as `]<]minimax[>[</function>]…`). No argument the model meant holds it. */
const ROUTER_MARKUP = /\]<\]minimax\[|<\]minimax\[>/
const damaged = (value: Json): boolean => typeof value === "string" ? ROUTER_MARKUP.test(value)
  : Array.isArray(value) ? value.some(damaged)
  : isJsonObject(value) ? Object.entries(value).some(([key, item]) => ROUTER_MARKUP.test(key) || damaged(item)) : false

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
  /** What the router garbled on the way is not the call the model wrote: the call is dropped as one whose argument
   * text did not arrive whole, named in the refusal, and the next generation writes it again. Arguments that arrived
   * empty are no matter of this dialect: whether a tool takes none is its schema's to say, and the Processor reads
   * every call against its schema at the one door, naming the field that is missing (desktop 2026-09-19: read here
   * as "did not arrive whole", browser_take_screenshot came as {} ten times over, the refusal naming no field). */
  override decode(tool: string, value: Json): Json {
    if (damaged(value)) throw new Error("the call's arguments carry the router's own markup: they did not arrive whole")
    return this.#values.has(tool) ? this.#values.get(tool)!.decode(value) : value
  }
  override encode(tool: string, value: Json): Json { return this.#values.has(tool) ? this.#values.get(tool)!.encode(value) : value }
  override text(output: readonly Json[]): ReadonlyMap<Json, string> {
    const parts = [...super.text(output)]
    // Source notation cannot turn a native thinking prefix into public prose.
    const words = parts.map(([, word]) => bareContent(word))
    const items = output.map(value => jsonObject(value, "Responses output item"))
    const reasoningBefore = items.find(item => item["type"] === "reasoning" && items.indexOf(item) < items.findIndex(item => item["type"] === "message"))
    const head = reasoningBefore === undefined ? undefined : misfiled((Array.isArray(reasoningBefore["content"]) ? reasoningBefore["content"] : [])
      .map(part => { const value = jsonObject(part, "reasoning content"); return typeof value["text"] === "string" ? value["text"] : "" }).join(""))
    const first = words.findIndex(word => word !== "")
    if (head !== undefined && first >= 0 && /^\S/u.test(words[first]!)) words[first] = head + words[first]!
    const joined = words.join("")
    let cut = 0
    const reasoned = items.some(item => item["type"] === "reasoning")
    const calling = items.some(item => item["type"] === "function_call")
    // The router may move the opening into reasoning, while leaving its tail
    // and standalone closing in text on either side of the tool calls.
    if (reasoned && calling && !/^\s*</.test(joined)) {
      let offset = 0
      for (const word of words) {
        // A split thought may begin after an opening backtick already filed under
        // reasoning. Its remaining backtick is not a quoted public envelope.
        if (/^\s*<\/(?:mm:)?think>\s*$/.test(word) && !/^\s*(?:`|~{3})/.test(joined)) { cut = offset + word.length; break }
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
