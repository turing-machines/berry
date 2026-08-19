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
 * The OpenAI adapter: the chat dialect carried over the official `openai`
 * library. The dialect nuance owned here: this endpoint caps output with
 * `max_completion_tokens`. A `baseUrl` seats any OpenAI-compatible server
 * (vLLM, ollama) on the same adapter.
 */
export type OpenAISeat = Readonly<{
  key: string
  wire: string
  baseUrl?: string
  maxOutput?: number
  temperature?: number
  /** User tool wires seated at composition — they project beside the
   * machine instructions under the same mask. */
  tools?: readonly ToolWire[]
  /** The plane reader for a seat that reads images (§4 vision). */
  vision?: Vision
  /** Witnesses inject their own fetch; production uses the platform's. */
  fetch?: typeof globalThis.fetch
}>

export class OpenAIModel implements Model {
  private readonly seat: OpenAISeat
  private readonly client: OpenAI

  constructor(seat: OpenAISeat) {
    this.seat = seat
    this.client = new OpenAI({
      apiKey: seat.key,
      ...(seat.baseUrl === undefined ? {} : { baseURL: seat.baseUrl }),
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
        ...(this.seat.maxOutput === undefined ? {} : { max_completion_tokens: this.seat.maxOutput }),
      })
      log.info("complete", {
        vendor: "openai",
        model: this.seat.wire,
        ms: Date.now() - started,
        ...(response.usage === undefined
          ? {}
          : { prompt: response.usage.prompt_tokens, completion: response.usage.completion_tokens }),
      })
      return readCompletion(response as unknown as Json)
    } catch (error) {
      log.fault("wire_failed", { vendor: "openai", model: this.seat.wire, ms: Date.now() - started, hint: String(error).slice(0, 200) })
      throw new Error(`openai ${this.seat.wire}: ${String(error).slice(0, 300)}`)
    }
  }
}
