import type { ContentBlockParam, MessageParam, Tool, ToolResultBlockParam } from "@anthropic-ai/sdk/resources/messages/messages"
import { Modalities, type ModalityDefinition, type MessagePart, type GenerationItem, type Context, type ContextMessage, type Generation, type Usage, addressLabel, bareContent, contextContent, invocationMetadata, toolDescription, type AddressFormat } from "../../../model.ts"
import { decodeJson, encodeJson, isJsonObject, jsonObject, jsonText, type Json } from "../../../utils/json.ts"
import { encodeBase64 } from "../../../utils/base64.ts"
import { decodeUtf8 } from "../../../utils/utf8.ts"
import { shortened, shortSpellings } from "../../../utils/reference-text.ts"
import { cutWords, lostCallsDraft, type LostCall } from "../generation-cuts.ts"

export type AnthropicIdentity = Readonly<{ model: string; endpoint: string; modalities?: ModalityDefinition }>
export const ANTHROPIC_ENDPOINT = "https://api.anthropic.com"
const continuationMediaType = "application/vnd.berry.anthropic+json"
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"])

/** Model capability and wire capability are separate: the Messages API takes text, pictures and PDF documents in,
 * and gives text out, whatever the model behind it could do elsewhere. */
export class AnthropicMedia {
  readonly modalities: Modalities
  constructor(modalities?: ModalityDefinition) {
    this.modalities = new Modalities(modalities).intersect({ input: ["text", "image", "file"], output: ["text"] })
  }

  /** Content blocks for the window's parts: text as text, a picture or a document as its own block after a label that
   * names it, a text attachment as its text; a format this endpoint does not take stands as its address and a note. */
  input(parts: readonly MessagePart[]): ContentBlockParam[] {
    return parts.flatMap((part): ContentBlockParam[] => {
      if (part.kind === "text") return part.text === "" ? [] : [{ type: "text", text: part.text }]
      const label: ContentBlockParam = { type: "text", text: part.name === undefined ? part.mediaType : `${part.name} (${part.mediaType})` }
      if (part.mediaType === "text/plain" || part.mediaType === "application/json") return [label, { type: "text", text: decodeUtf8(part.data) }]
      const supported = this.modalities.accepts("input", part.mediaType)
      if (supported && IMAGE_TYPES.has(part.mediaType)) return [label, { type: "image", source: { type: "base64", media_type: part.mediaType as "image/png", data: encodeBase64(part.data) } }]
      if (supported && part.mediaType === "application/pdf") return [label, { type: "document", source: { type: "base64", media_type: "application/pdf", data: encodeBase64(part.data) } }]
      const format = part.mediaType === "application/pdf" ? "PDF" : part.mediaType.split("/")[0]
      return [{ type: "text", text: `${part.mediaType} (${part.data.length} bytes; this model endpoint does not accept native ${format} input in this format. The complete file is stored at the address above, but its contents are not shown. Use file tools to materialize its bytes and choose a suitable parser or extractor.)` }]
    })
  }

  validateOutput(items: readonly GenerationItem[]): void {
    for (const item of items) {
      if (item.kind === "call") continue
      const type = item.kind === "text" ? "text/plain" : item.mediaType
      if (!this.modalities.accepts("output", type)) throw new Error(`model returned an undeclared output modality: ${type}`)
    }
  }
}

const text = (value: Json | undefined, name: string): string => {
  if (typeof value !== "string") throw new Error(`Messages ${name} is not text`)
  return value
}

/** The generation's items read off the native content: words and calls; hidden reasoning is the continuation's. */
const contentItems = (content: readonly Json[]): GenerationItem[] => content.flatMap((value): GenerationItem[] => {
  const block = jsonObject(value, "Messages content block")
  if (block["type"] === "thinking" || block["type"] === "redacted_thinking") return []
  if (block["type"] === "text") { const word = text(block["text"], "text"); return word.trim() === "" ? [] : [{ kind: "text", text: word }] }
  if (block["type"] === "tool_use") {
    const tool = text(block["name"], "tool name")
    if (tool === "" || text(block["id"], "tool use id") === "") throw new Error("Messages tool use has an empty name or id")
    const input = block["input"]
    if (!isJsonObject(input)) throw new Error("Messages tool use input is not an object")
    return [{ kind: "call", tool, arguments: input }]
  }
  throw new Error(`unsupported Messages content block: ${String(block["type"])}`)
})

const contentSignature = (parts: readonly (MessagePart | GenerationItem)[], spelling: (text: string) => string): string => jsonText(parts.flatMap((part): Json[] => {
  if (part.kind === "call") return []
  if (part.kind === "data") return [{ kind: "data", mediaType: part.mediaType, data: encodeBase64(part.data) }]
  const held = spelling(bareContent(part.text))
  return held.trim() === "" ? [] : [{ kind: "text", text: held }]
}))

/** The native content of an accepted generation, replayed as it stood when it is the same model's and says what the
 * record says: the hidden reasoning and its signature ride along, and the turn is never edited (a thinking block
 * passed back changed, or after an edited turn, is refused by the API). A message the record holds otherwise is
 * spelled from its words and calls. */
const replay = (message: Extract<ContextMessage, { role: "assistant" }>, identity: AnthropicIdentity, visible: readonly string[]): readonly Json[] | undefined => {
  if (message.continuation?.mediaType !== continuationMediaType) return undefined
  const saved = jsonObject(decodeJson(message.continuation.data), "Messages continuation")
  if (saved["model"] !== identity.model || saved["endpoint"] !== identity.endpoint) return undefined
  const content = saved["content"]
  if (!Array.isArray(content)) throw new Error("Messages continuation content is invalid")
  const projected = contentItems(content)
  const spellings = shortSpellings(visible)
  const spelling = (held: string): string => shortened(spellings, held)
  if (contentSignature(projected, spelling) !== contentSignature(message.content, spelling)) return undefined
  const calls = projected.filter(item => item.kind === "call")
  if (calls.length !== (message.calls?.length ?? 0) || calls.some((call, slot) => call.tool !== message.calls?.[slot]?.tool || spelling(jsonText(call.arguments)) !== spelling(jsonText(message.calls[slot]!.args)))) return undefined
  return content
}

export type MessagesOptions = Readonly<{
  /** Whether a replayed turn carries its thinking blocks; off after the API refused them, so the turn stands by its words. */
  thinking?: boolean
}>

/** The window as the Messages API takes it: turns alternate, so every message that is not the model's joins one user
 * turn, a call's results first, then the words that followed them; the model's own turns replay their native content.
 * The last user block carries the cache breakpoint: the prefix through it is what the next generation reads again. */
export const anthropicMessages = (context: Context, identity: AnthropicIdentity, format: AddressFormat = "line", options: MessagesOptions = {}): MessageParam[] => {
  const media = new AnthropicMedia(identity.modalities)
  const turns: MessageParam[] = []
  const pending = new Map<string, Readonly<{ id: string; metadata: string | undefined }>>()
  const ids = new Set<string>()
  let nextCall = 0
  const user = (blocks: readonly ContentBlockParam[]): void => {
    if (blocks.length === 0) return
    const tail = turns.at(-1)
    if (tail !== undefined && tail.role === "user" && Array.isArray(tail.content)) tail.content.push(...blocks)
    else turns.push({ role: "user", content: [...blocks] })
  }
  for (const message of context.messages) {
    if (message.role === "tool") {
      const call = pending.get(message.call)
      if (call === undefined) throw new Error(`tool result has no pending provider call: ${message.call}`)
      pending.delete(message.call)
      const content = contextContent(message, context.addresses, format)
      const receipt = call.metadata === undefined ? content : [{ kind: "text" as const, text: call.metadata }, ...content]
      const blocks = media.input(receipt).flatMap((block): NonNullable<ToolResultBlockParam["content"]> extends infer C ? C extends readonly (infer B)[] ? B[] : never : never => block.type === "text" || block.type === "image" || block.type === "document" ? [block] : [])
      const result: ToolResultBlockParam = { type: "tool_result", tool_use_id: call.id, ...(blocks.length === 0 ? {} : { content: blocks }) }
      user([result])
      continue
    }
    if (pending.size > 0) throw new Error(`${message.role} message precedes completion of a provider tool-call batch`)
    if (message.role !== "assistant") { user(media.input(contextContent(message, context.addresses, format))); continue }
    const continued = replay(message, identity, context.addresses)
    const blocks: ContentBlockParam[] = []
    if (continued !== undefined) {
      for (const value of continued) {
        const block = jsonObject(value, "Messages content block")
        if ((block["type"] === "thinking" || block["type"] === "redacted_thinking") && options.thinking === false) continue
        blocks.push(block as unknown as ContentBlockParam)
      }
    } else {
      // Foreign or unreplayable words: the record's text and the address it stands at, as the window spells them.
      for (const part of contextContent(message, context.addresses, format)) if (part.kind === "text" && part.text !== "") blocks.push({ type: "text", text: part.text })
    }
    const uses = continued?.map(value => jsonObject(value, "Messages content block")).filter(block => block["type"] === "tool_use")
    for (const [slot, call] of (message.calls ?? []).entries()) {
      let id = uses === undefined ? `toolu_${nextCall}` : text(uses[slot]?.["id"], "tool use id")
      nextCall += 1
      if (uses === undefined) while (ids.has(id)) id = `toolu_${nextCall++}`
      if (ids.has(id) || pending.has(call.id)) throw new Error("Messages history has a duplicate tool use id")
      ids.add(id)
      pending.set(call.id, { id, metadata: invocationMetadata(call) })
      if (continued === undefined) blocks.push({ type: "tool_use", id, name: call.tool, input: call.args })
    }
    if (blocks.length === 0) continue
    turns.push({ role: "assistant", content: blocks })
  }
  if (pending.size > 0) throw new Error("provider context has an incomplete tool-call batch")
  // The API's first turn is the person's: a window that opens on the model's own words is preceded by the fact.
  if (turns[0]?.role === "assistant") turns.unshift({ role: "user", content: [{ type: "text", text: "Earlier messages stand before this window." }] })
  const last = turns.at(-1)
  if (last !== undefined && last.role === "user" && Array.isArray(last.content) && last.content.length > 0) {
    const block = last.content.at(-1)!
    if (block.type === "text" || block.type === "image" || block.type === "document" || block.type === "tool_result") last.content[last.content.length - 1] = { ...block, cache_control: { type: "ephemeral" } } as ContentBlockParam
  }
  return turns
}

export const anthropicTool = (tool: Context["tools"][number], visible: readonly string[] = [], format: AddressFormat = "line"): Tool => ({
  name: tool.name, description: toolDescription(tool, visible, format), input_schema: tool.parameters as unknown as Tool.InputSchema,
})

/** The message as the stream assembled it, or as the API returned it whole: what the codec reads. */
export type AssembledMessage = Readonly<{
  id: string
  content: readonly Json[]
  stopReason: string | undefined
  stopDetails?: Readonly<{ category?: string | undefined; explanation?: string | undefined }> | undefined
  usage?: Readonly<{ input: number; cached: number; created: number; output: number }> | undefined
  /** A cut of the adapter's own: the wall's name, when a wall ended the stream. */
  cut?: string | undefined
  /** The calls whose input had not closed when the stream ended. */
  lost?: readonly LostCall[] | undefined
}>

/** Address labels on the model's own past words are carried by the record, not injected into a replayed turn: the
 * label here is for the words the codec spells itself. */
export const labelled = (address: string | undefined, visible: readonly string[], format: AddressFormat): string => address === undefined ? "" : addressLabel(address, visible, format)

export const anthropicGeneration = (identity: AnthropicIdentity, message: AssembledMessage): Generation => {
  const made = contentItems(message.content)
  new AnthropicMedia(identity.modalities).validateOutput(made)
  const stop = message.stopReason
  const lost = message.lost ?? []
  const cut = message.cut ?? (stop === "max_tokens" ? "max_output_tokens" : undefined)
  if (stop === "refusal") {
    // The model declined: its words, when it gave any, and the reason the API states, so the person reads a halt
    // and not a silence; the generation stands as a stop, never as a fault to retry.
    const detail = [message.stopDetails?.category, message.stopDetails?.explanation].filter((held): held is string => typeof held === "string" && held !== "").join(": ")
    return Object.freeze({ items: Object.freeze([...made, { kind: "text" as const, text: `The model declined to continue${detail === "" ? "" : ` (${detail})`}.` }]), finishReason: "stop" as const, ...usageOf(identity, message) })
  }
  if (stop !== undefined && !["end_turn", "tool_use", "stop_sequence", "max_tokens", "pause_turn", "model_context_window_exceeded"].includes(stop)) throw new Error(`${identity.model} returned an unsupported stop reason: ${stop}`)
  const calling = made.filter(item => item.kind === "call").length
  const limit = stop === "model_context_window_exceeded" ? "the model's context window is full: this generation could not fit its output; compaction is the road"
    : cutWords({ cut, calling, lost, visible: made.some(item => item.kind !== "call"), outputTokens: message.usage?.output })
  const continuation = { mediaType: continuationMediaType, data: encodeJson({ model: identity.model, endpoint: identity.endpoint, content: [...message.content] }) }
  return Object.freeze({
    items: Object.freeze(made),
    finishReason: calling > 0 ? "tool" : limit !== undefined ? "limit" : "stop",
    ...(limit === undefined ? {} : { limit, cause: stop === "model_context_window_exceeded" ? "context_window" : cut ?? "argument_cut" }),
    ...(lost.length === 0 ? {} : { draft: lostCallsDraft(lost) }),
    continuation,
    ...usageOf(identity, message),
  })
}

/** The provider's count in the record's vector: every input token the model read, the cached prefix among them,
 * every output token; the model's wire, for the meter. Cache writes are read as input: they cost a quarter more,
 * and the meter's estimate stays under the bill, never above it. */
const usageOf = (identity: AnthropicIdentity, message: AssembledMessage): Readonly<{ usage?: Usage }> => message.usage === undefined ? {}
  : { usage: { input: message.usage.input + message.usage.cached + message.usage.created, output: message.usage.output, cached: message.usage.cached, model: identity.model } }
