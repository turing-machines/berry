import Anthropic from "@anthropic-ai/sdk"
import type { JsonValue } from "../../../core/json.ts"
import { isJsonObject } from "../../../core/json.ts"
import { fault } from "../../../core/fault.ts"
import type { MediaPart, Model, ModelCard, ModelConfig, ModelContext, ModelEntry, ModelEvent, ModelUsage, ProjectedPart } from "../../../ports/model.ts"
import { MODEL_MEDIA_UNSUPPORTED } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import { providerFault } from "../openai-wire.ts"
import type { ProviderSheet } from "../catalog.ts"

/**
 * The Anthropic adapter: the Messages API dialect spoken to
 * api.anthropic.com through the vendor's own SDK — the SDK is
 * transport (auth, SSE, its error shapes feed the one §10.13
 * classifier); the dialect logic below is this module's, witnessed
 * against scripted events. The declared absorbers (§10.17), each a
 * vendor law the wire enforces:
 *  - a tool_result may only follow its tool_use ADJACENTLY, and two
 *    same-role messages in a row refuse — the render merges
 *    consecutive roles and keeps each pass's results in one user turn;
 *  - the first message must be the user's — a window opening
 *    mid-run gains one machine-named line;
 *  - `max_tokens` is required on every request — the user's params
 *    value rides, else the card's stated output limit, else a floor;
 *  - thinking blocks are signed provider state: they return through
 *    the §10.15 carry exactly as streamed, replayed at the head of
 *    the pass's own assistant turn, never re-derived.
 * Quirks stop here (§17.1); the card knowledge is the catalog
 * sheet's (catalog/anthropic.yaml, §10.22).
 */
export type AnthropicConfig = Readonly<{
  apiKey: string
  /** Transport override; absent, api.anthropic.com speaks. */
  baseURL?: string
  /** §10.22: the provider's catalog sheet. */
  sheet?: ProviderSheet
  /** Injectable stream opener for witnesses; a real adapter opens
   * through the SDK client. */
  open?: (body: Readonly<{ [key: string]: unknown }>, signal: AbortSignal) => Promise<AsyncIterable<AnthropicEvent>>
  /** §18.3: the `model.anthropic` channel; unwired says nothing. */
  log?: Log
}>

const DEFAULT_MAX_TOKENS = 8192

type ContentBlock = Readonly<{ [key: string]: JsonValue }>
type Message = Readonly<{ role: "user" | "assistant"; content: readonly ContentBlock[] }>

const textBlock = (text: string): ContentBlock => ({ type: "text", text })

const renderText = (parts: readonly ProjectedPart[]): string =>
  parts
    .flatMap((part) => {
      if (part.kind === "media") return []
      if (part.kind === "text") return [part.text]
      if (part.kind === "json") return [JSON.stringify(part.value)]
      throw fault("part_unprojected", { block: part.block, expected: "projected parts only (§10.2)" })
    })
    .join("\n")

/** §10.5: what this dialect carries — image and PDF blocks; anything
 * else refuses before any request, a deterministic teaching. */
const mediaBlock = (part: MediaPart): ContentBlock => {
  const kind = part.mediaType.toLowerCase().split(";")[0]?.trim() ?? ""
  if (kind.startsWith("image/")) {
    return { type: "image", source: { type: "base64", media_type: kind, data: part.data } }
  }
  if (kind === "application/pdf") {
    return { type: "document", source: { type: "base64", media_type: kind, data: part.data } }
  }
  throw fault(MODEL_MEDIA_UNSUPPORTED, {
    mediaType: part.mediaType,
    carried: ["image/*", "application/pdf"],
    mend: "this wire dialect has no shape for the type; narrow the config's modalities, or route the bytes through a program",
  })
}

const contentBlocks = (parts: readonly ProjectedPart[]): ContentBlock[] => {
  const text = renderText(parts)
  const media = parts.filter((part): part is MediaPart => part.kind === "media")
  return [...(text.length === 0 ? [] : [textBlock(text)]), ...media.map(mediaBlock)]
}

/** §10.16: the digest hex supplies wire correlation, the `sha256:` tag
 * stays home — the same one law as the chat dialect. */
const wireCallId = (id: string): string => (id.startsWith("sha256:") ? id.slice("sha256:".length) : id)

/** The carry's one shape (§10.15): the thinking blocks EXACTLY as the
 * provider streamed them, signatures included. */
const carriedThinking = (carry: JsonValue | null): readonly ContentBlock[] => {
  if (!isJsonObject(carry)) return []
  const held = carry["thinking_blocks"]
  return Array.isArray(held) ? held.filter(isJsonObject) : []
}

/**
 * §10.16: the render reconstructs each pass as one assistant turn —
 * carried thinking first, text, then the call batch — with the pass's
 * results merged into the ONE user turn that follows (the vendor
 * refuses non-adjacent pairs and consecutive same-role messages).
 */
export const anthropicMessages = (context: ModelContext): readonly Message[] => {
  const messages: { role: "user" | "assistant"; content: ContentBlock[] }[] = []
  const push = (role: "user" | "assistant", blocks: readonly ContentBlock[]): void => {
    if (blocks.length === 0) return
    const last = messages[messages.length - 1]
    if (last !== undefined && last.role === role) last.content.push(...blocks) // consecutive same-role messages refuse — merge
    else messages.push({ role, content: [...blocks] })
  }

  for (const entry of context.window) {
    if ("projected" in entry) {
      if (entry.message.role === "assistant") push("assistant", contentBlocks(entry.projected))
      else push("user", contentBlocks(entry.projected))
    } else if ("rendered" in entry) {
      const result: ContentBlock = { type: "tool_result", tool_use_id: wireCallId(entry.message.call), content: JSON.stringify(entry.rendered) }
      // §10.3/§10.5: the continued read's media ride as sibling blocks
      // in the same user turn, right behind the result.
      push("user", [result, ...(entry.media ?? []).map(mediaBlock)])
    } else {
      push("assistant", [{ type: "tool_use", id: wireCallId(entry.id), name: entry.message.tool as string, input: entry.message.input }])
    }
  }

  // §10.15: the carry returns at the HEAD of the pass's own assistant
  // turn — thinking precedes text and calls in this dialect.
  const carried = carriedThinking(context.carry)
  if (carried.length > 0) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i]
      if (message !== undefined && message.role === "assistant") {
        message.content.unshift(...carried)
        break
      }
    }
  }

  push("user", [textBlock(context.brief)]) // §10.14: the transient tail
  if (messages[0]?.role !== "user") {
    messages.unshift({ role: "user", content: [textBlock("[machine] the visible window opens past earlier turns")] })
  }
  return messages
}

/** §10.18: the wire facts the machine owns — dropped from params,
 * never spread. `max_tokens` stays the user's to tune: the dialect
 * requires one, so the card's stated limit (or a floor) fills in. */
const MACHINE_OWNED = new Set(["model", "messages", "system", "tools", "stream"])

export const anthropicRequest = (config: ModelConfig, context: ModelContext, cardLimit: number | undefined): Readonly<{ [key: string]: unknown }> => {
  const params = isJsonObject(config.params) ? config.params : {}
  const tuning = Object.fromEntries(Object.entries(params).filter(([key]) => !MACHINE_OWNED.has(key)))
  const maxTokens = typeof params["max_tokens"] === "number" && params["max_tokens"] > 0 ? params["max_tokens"] : (cardLimit ?? DEFAULT_MAX_TOKENS)
  const system = renderText(context.system)
  return {
    ...tuning,
    model: config.model.model,
    max_tokens: maxTokens,
    ...(system.length === 0 ? {} : { system }),
    messages: anthropicMessages(context),
    ...(context.tools.length === 0
      ? {}
      : { tools: context.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.input })) }),
    stream: true,
  }
}

const approxTokens = (chars: number): number => Math.ceil(chars / 4)

/** The stream-event shape this fold reads — structural, so the fold
 * is witnessed without the SDK (the SDK's RawMessageStreamEvent is a
 * superset). */
export type AnthropicEvent = Readonly<{
  type?: string
  index?: number
  message?: Readonly<{ usage?: Readonly<{ input_tokens?: number; output_tokens?: number }> }>
  content_block?: Readonly<{ type?: string; id?: string; name?: string; thinking?: string; data?: string }>
  delta?: Readonly<{ type?: string; text?: string; partial_json?: string; thinking?: string; signature?: string; stop_reason?: string | null }>
  usage?: Readonly<{ output_tokens?: number }>
}>

/** The Messages stream fold — block-indexed events to the port's
 * alphabet. Thinking never crosses as content: the tick is the one
 * estimate, and the blocks (signatures riding) become the carry. */
export class AnthropicFold {
  private input = 0
  private output: number | undefined
  private reasoningChars = 0
  private callChars = 0
  private readonly thinking: { [index: number]: { type: "thinking"; thinking: string; signature?: string } | { type: "redacted_thinking"; data: string } } = {}
  private readonly openCalls: { [index: number]: { name: string; named: boolean; flowed: boolean } } = {}

  chunk(event: AnthropicEvent): readonly ModelEvent[] {
    const events: ModelEvent[] = []
    if (event.type === "message_start") {
      this.input = event.message?.usage?.input_tokens ?? 0
      return events
    }
    if (event.type === "content_block_start" && event.index !== undefined) {
      const block = event.content_block
      if (block?.type === "tool_use") {
        this.openCalls[event.index] = { name: block.name ?? "", named: false, flowed: false }
      } else if (block?.type === "thinking") {
        this.thinking[event.index] = { type: "thinking", thinking: block.thinking ?? "" }
      } else if (block?.type === "redacted_thinking") {
        this.thinking[event.index] = { type: "redacted_thinking", data: block.data ?? "" }
      }
      return events
    }
    if (event.type === "content_block_delta" && event.index !== undefined) {
      const delta = event.delta
      if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text.length > 0) {
        events.push({ kind: "text", delta: delta.text })
      } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
        const call = this.openCalls[event.index]
        if (call !== undefined && delta.partial_json.length > 0) {
          this.callChars += delta.partial_json.length
          events.push({ kind: "call", index: event.index, tool: call.named ? "" : call.name, inputDelta: delta.partial_json, tokens: approxTokens(this.callChars) })
          call.named = true
          call.flowed = true
        }
      } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
        const held = this.thinking[event.index]
        if (held !== undefined && held.type === "thinking") held.thinking += delta.thinking
        this.reasoningChars += delta.thinking.length
        events.push({ kind: "reasoning", tokens: approxTokens(this.reasoningChars) })
      } else if (delta?.type === "signature_delta" && typeof delta.signature === "string") {
        const held = this.thinking[event.index]
        if (held !== undefined && held.type === "thinking") held.signature = (held.signature ?? "") + delta.signature
      }
      return events
    }
    if (event.type === "content_block_stop" && event.index !== undefined) {
      const call = this.openCalls[event.index]
      if (call !== undefined && !call.flowed) {
        // A no-argument call streams no input_json_delta at all — the
        // block's close states the empty object, so decode still
        // assembles a lawful input.
        events.push({ kind: "call", index: event.index, tool: call.named ? "" : call.name, inputDelta: "{}", tokens: approxTokens(this.callChars) })
        call.named = true
        call.flowed = true
      }
      return events
    }
    if (event.type === "message_delta") {
      if (typeof event.usage?.output_tokens === "number") this.output = event.usage.output_tokens
      return events
    }
    return events
  }

  end(): readonly ModelEvent[] {
    const blocks = Object.entries(this.thinking)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, held]) => held as unknown as JsonValue)
    const carry: JsonValue | null = blocks.length === 0 ? null : { thinking_blocks: blocks }
    const usage: ModelUsage | null = this.output === undefined ? null : { input: this.input, output: this.output, reasoning: null }
    return [{ kind: "end", carry, usage }]
  }
}

export class AnthropicChat implements Model {
  private readonly sheet: ProviderSheet | undefined
  private readonly open: NonNullable<AnthropicConfig["open"]>
  private readonly log: Log

  constructor(config: AnthropicConfig) {
    this.sheet = config.sheet
    const client = new Anthropic(config.baseURL === undefined ? { apiKey: config.apiKey } : { apiKey: config.apiKey, baseURL: config.baseURL })
    this.open =
      config.open ?? (async (body, signal) => (await client.messages.create(body as never, { signal })) as unknown as AsyncIterable<AnthropicEvent>)
    this.log = config.log ?? SILENT
  }

  async card(ref: Readonly<{ provider: string; model: string }>): Promise<ModelCard | undefined> {
    return this.sheet?.card(ref.model)
  }

  async list(): Promise<readonly ModelEntry[]> {
    return (this.sheet?.curated ?? []).map((model) => {
      const card = this.sheet?.card(model)
      return { ref: { provider: "anthropic", model }, ...(card === undefined ? {} : { card }) }
    })
  }

  async *generate(config: ModelConfig, context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const body = anthropicRequest(config, context, this.sheet?.card(config.model.model)?.outputLimit)
    this.log.info("request", () => ({ model: config.model.model, messages: (body["messages"] as readonly unknown[]).length, tools: context.tools.length }))
    try {
      const stream = await this.open(body, signal)
      this.log.debug("stream open", { model: config.model.model })
      const fold = new AnthropicFold()
      for await (const event of stream) {
        yield* fold.chunk(event)
      }
      yield* fold.end()
    } catch (error) {
      // §10.13: the ONE structural classifier both chat dialects share —
      // the SDK's APIError carries `status` and an `error` payload, so a
      // 4xx refusal teaches and everything transient stays the wire's.
      providerFault(error, signal)
    }
  }
}
