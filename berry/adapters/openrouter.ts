import OpenAI from "openai"
import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../machine/compile.ts"
import type { Model } from "../model/model.ts"
import { logOf } from "../infra/log.ts"
import type { ToolWire, Vision } from "./chat-wire.ts"
import { readCompletion, wireMessages, wireTools } from "./chat-wire.ts"

const log = logOf("wire")

/**
 * The OpenRouter adapter: the chat dialect over OpenRouter's own
 * OpenAI-compatible REST face, carried by the `openai` library. The
 * vendor SDK once sat here and its zod validation refused wire parts the
 * REST endpoint happily serves (a video_url part died 5 ms from home,
 * never reaching the network) — the machine speaks the wire, not a
 * client library's opinion of it.
 */
export type OpenRouterSeat = Readonly<{
  key: string
  wire: string
  maxOutput?: number
  temperature?: number
  /** User tool wires seated at composition — they project beside the
   * machine instructions under the same mask. */
  tools?: readonly ToolWire[]
  /** The plane reader for a seat that reads media (§4 vision). */
  vision?: Vision
  /** Witnesses inject their own fetch; production uses the platform's. */
  fetch?: typeof globalThis.fetch
}>

/** This provider's own quirk, dying in this provider's adapter: some
 * OpenRouter-served reasoning models (minimax) leak thinking wrappers into
 * content — a matched <think>/<mm:think> block, a dangling closing tag at
 * the start (its opening half stripped upstream), or a dangling opening
 * tag with reasoning to the end. None of it is content; nor is the outer
 * whitespace the excision leaves — including the bare leading newlines an
 * upstream strip leaves when the whole block was already cut. */
const stripReasoningDebris = (text: string): string =>
  text
    .replace(/<([a-z]+:)?think>[\s\S]*?<\/([a-z]+:)?think>/gi, "")
    .replace(/^\s*<\/([a-z]+:)?think>/i, "")
    .replace(/<([a-z]+:)?think>[\s\S]*$/i, "")
    .trim()

/** The quirk applied where the choice's content lives; everything else
 * passes to the one reader untouched. */
const debrided = (payload: Json): Json => {
  const held = payload as { choices?: { message?: { content?: unknown } }[] }
  const spoken = held.choices?.[0]?.message?.content
  if (typeof spoken !== "string") return payload
  const content = stripReasoningDebris(spoken)
  const message = held.choices?.[0]?.message as { content?: unknown }
  message.content = content === "" ? null : content
  return payload
}

export class OpenRouterModel implements Model {
  private readonly seat: OpenRouterSeat
  private readonly client: OpenAI

  constructor(seat: OpenRouterSeat) {
    this.seat = seat
    this.client = new OpenAI({
      apiKey: seat.key,
      baseURL: "https://openrouter.ai/api/v1",
      ...(seat.fetch === undefined ? {} : { fetch: seat.fetch }),
    })
  }

  async complete(context: Context): Promise<Completion> {
    const temperature = this.seat.temperature
    const tools = wireTools(context.tools, this.seat.tools)
    const started = Date.now()
    try {
      const response = await this.client.chat.completions.create({
        model: this.seat.wire,
        messages: wireMessages(context, this.seat.vision) as unknown as OpenAI.ChatCompletionMessageParam[],
        stream: false,
        ...(tools.length === 0 ? {} : { tools: tools as unknown as OpenAI.ChatCompletionTool[] }),
        ...(temperature === undefined ? {} : { temperature }),
        ...(this.seat.maxOutput === undefined ? {} : { max_tokens: this.seat.maxOutput }),
      })
      log.info("complete", {
        vendor: "openrouter",
        model: this.seat.wire,
        ms: Date.now() - started,
        ...(response.usage === undefined || response.usage === null
          ? {}
          : { prompt: response.usage.prompt_tokens, completion: response.usage.completion_tokens }),
      })
      return readCompletion(debrided(response as unknown as Json))
    } catch (error) {
      log.fault("wire_failed", {
        vendor: "openrouter",
        model: this.seat.wire,
        ms: Date.now() - started,
        hint: String(error).slice(0, 200),
      })
      throw new Error(`openrouter ${this.seat.wire}: ${String(error).slice(0, 300)}`)
    }
  }
}
