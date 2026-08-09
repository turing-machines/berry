import OpenAI from "openai"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import type { MessagePart } from "../../core/message.ts"
import type { Llm, LlmConfig, LlmContext, LlmEvent } from "../../ports/llm.ts"
import type { Log } from "../../ports/log.ts"
import { SILENT } from "../../ports/log.ts"

/**
 * The first LLM adapter: OpenAI-compatible chat streaming (OpenRouter and
 * kin through `baseURL`). It translates only between LlmContext/LlmEvent
 * and the wire (§17.1) — authentication, wire format and quirks stop
 * here (§10.18). The wire-to-record path transforms exactly twice
 * (§10.17): a stray reasoning marker scrubbed, the channel's opening
 * newlines dropped; after this adapter the fold is a fold.
 */

const renderParts = (parts: readonly MessagePart[]): string =>
  parts
    .map((part) => {
      if (part.kind === "text") return part.text
      if (part.kind === "json") return JSON.stringify(part.value)
      return `[block ${part.block}]`
    })
    .join("\n")

type WireMessage = Readonly<{
  role: "system" | "user" | "assistant" | "tool"
  content: string
  tool_calls?: readonly Readonly<{ id: string; type: "function"; function: Readonly<{ name: string; arguments: string }> }>[]
  tool_call_id?: string
  reasoning?: JsonValue
}>

/**
 * §10.16: the adapter reconstructs each pass as the one assistant message
 * the provider saw — text, call batch and carry together, results
 * following in call order. Berry BlockIds supply wire correlation. §14.6:
 * only `tool` and `input` render back — `targets` is machine metadata and
 * never reaches the wire.
 */
export const wireMessages = (context: LlmContext): readonly WireMessage[] => {
  const messages: WireMessage[] = [{ role: "system", content: renderParts(context.system) }]
  let pending: { content: string; calls: { id: string; name: string; args: string }[] } | undefined

  const flush = (): void => {
    if (pending === undefined) return
    const message: WireMessage =
      pending.calls.length === 0
        ? { role: "assistant", content: pending.content }
        : {
            role: "assistant",
            content: pending.content,
            tool_calls: pending.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } })),
          }
    messages.push(message)
    pending = undefined
  }

  for (const entry of context.window) {
    if ("projected" in entry) {
      flush()
      if (entry.message.role === "assistant") {
        pending = { content: renderParts(entry.projected), calls: [] }
      } else {
        messages.push({ role: entry.message.role, content: renderParts(entry.projected) })
      }
    } else if ("rendered" in entry) {
      flush()
      // §15.9/§17.6: the enriched projection derived at context build is
      // the one provider-facing result — the adapter only serializes it.
      messages.push({ role: "tool", tool_call_id: entry.message.call, content: JSON.stringify(entry.rendered) })
    } else {
      if (pending === undefined) pending = { content: "", calls: [] }
      pending.calls.push({ id: entry.id, name: entry.message.tool as string, args: JSON.stringify(entry.message.input) })
    }
  }
  flush()

  if (context.carry !== null) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i] as WireMessage
      if (message.role === "assistant") {
        messages[i] = { ...message, reasoning: context.carry } // the carry returns in the provider's own structure (§10.15)
        break
      }
    }
  }

  messages.push({ role: "system", content: context.brief }) // §10.14: the transient tail
  return messages
}

export const wireTools = (
  context: LlmContext,
): readonly Readonly<{ type: "function"; function: Readonly<{ name: string; description: string; parameters: JsonValue }> }>[] =>
  context.tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.input },
  }))

/** The minimal chunk shape this adapter reads — kept local so the fold is
 * testable without the vendor SDK. */
export type WireChunk = Readonly<{
  choices?: readonly Readonly<{
    delta?: Readonly<{
      content?: string | null
      reasoning?: string | null
      tool_calls?: readonly Readonly<{ index: number; function?: Readonly<{ name?: string; arguments?: string }> }>[]
    }>
  }>[]
}>

const MARKERS = ["<think>", "</think>"]

/**
 * The stream fold with the two §10.17 transforms. Opening newlines drop;
 * one stray reasoning marker at the channel's start scrubs; nothing else
 * is ever touched — an account that can only agree is not a check.
 */
export class DeltaFold {
  private opened = false
  private lead = ""
  private reasoningChars = 0
  private reasoningText = ""

  chunk(chunk: WireChunk): readonly LlmEvent[] {
    const events: LlmEvent[] = []
    const delta = chunk.choices?.[0]?.delta
    if (delta === undefined) return events
    if (typeof delta.reasoning === "string" && delta.reasoning.length > 0) {
      this.reasoningText += delta.reasoning
      this.reasoningChars += delta.reasoning.length
      events.push({ kind: "reasoning", volume: this.reasoningChars })
    }
    if (typeof delta.content === "string" && delta.content.length > 0) {
      const text = this.open(delta.content)
      if (text.length > 0) events.push({ kind: "text", delta: text })
    }
    for (const call of delta.tool_calls ?? []) {
      events.push({
        kind: "call",
        index: call.index,
        tool: call.function?.name ?? "",
        inputDelta: call.function?.arguments ?? "",
      })
    }
    return events
  }

  end(): LlmEvent {
    return { kind: "end", carry: this.reasoningText.length > 0 ? { reasoning: this.reasoningText } : null }
  }

  private open(delta: string): string {
    if (this.opened) return delta
    this.lead += delta
    this.lead = this.lead.replace(/^\n+/, "")
    for (const marker of MARKERS) {
      if (this.lead.startsWith(marker)) {
        this.lead = this.lead.slice(marker.length).replace(/^\n+/, "")
        this.opened = true
        const out = this.lead
        this.lead = ""
        return out
      }
      if (marker.startsWith(this.lead)) return "" // a possible marker still building — hold the lead
    }
    this.opened = true
    const out = this.lead
    this.lead = ""
    return out
  }
}

export type OpenAiChatConfig = Readonly<{
  apiKey: string
  baseURL?: string
  /** §18.3: the `llm.<provider>` channel — request size, stream open,
   * per-delta at trace, what closed; unwired says nothing. */
  log?: Log
}>

export class OpenAiChatLlm implements Llm {
  private readonly client: OpenAI
  private readonly log: Log

  constructor(config: OpenAiChatConfig) {
    this.client = new OpenAI(config.baseURL === undefined ? { apiKey: config.apiKey } : { apiKey: config.apiKey, baseURL: config.baseURL })
    this.log = config.log ?? SILENT
  }

  generate(config: LlmConfig, context: LlmContext, signal: AbortSignal): AsyncIterable<LlmEvent> {
    const client = this.client
    const log = this.log
    return (async function* () {
      const tools = wireTools(context)
      const params = isJsonObject(config.params) ? config.params : {}
      const messages = wireMessages(context)
      log.info("request", () => ({
        model: config.model.model,
        messages: messages.length,
        chars: messages.reduce((n, m) => n + m.content.length, 0),
        tools: tools.length,
      }))
      const stream = await client.chat.completions.create(
        {
          model: config.model.model,
          messages: messages as never,
          ...(tools.length > 0 ? { tools: tools as never } : {}),
          stream: true,
          ...(params as object),
        },
        { signal },
      )
      log.debug("stream open", { model: config.model.model })
      const fold = new DeltaFold()
      for await (const chunk of stream) {
        const events = fold.chunk(chunk as WireChunk)
        if (log.enabled("trace")) log.trace("delta", { kinds: events.map((e) => e.kind) })
        yield* events
      }
      const end = fold.end()
      log.debug("stream end", { carry: end.kind === "end" && end.carry !== null })
      yield end
    })()
  }
}
