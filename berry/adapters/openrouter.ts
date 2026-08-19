import { HTTPClient, OpenRouter } from "@openrouter/sdk"
import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../machine/compile.ts"
import type { Model } from "../model/model.ts"
import { logOf } from "../infra/log.ts"
import type { ToolWire, Vision } from "./chat-wire.ts"
import { readCompletion, wireMessages, wireTools } from "./chat-wire.ts"

const log = logOf("wire")

/**
 * The OpenRouter adapter: the chat dialect carried over the official
 * `@openrouter/sdk`. The library speaks camelCase on the way in and out;
 * this seam converts to and from the dialect's wire spelling so the one
 * reader (`readCompletion`) keeps every charity and stop mapping.
 */
export type OpenRouterSeat = Readonly<{
  key: string
  wire: string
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

type Held = { readonly [key: string]: unknown }

const heldOf = (value: unknown): Held => (typeof value === "object" && value !== null ? (value as Held) : {})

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

/** SDK camel → wire snake: the parsed result re-spelled as the dialect the
 * one reader understands. */
const wireOfResult = (result: unknown): Json => {
  const choice = heldOf((heldOf(result)["choices"] as unknown[] | undefined)?.[0])
  const message = heldOf(choice["message"])
  const calls = (message["toolCalls"] as unknown[] | undefined)?.map((held) => {
    const call = heldOf(held)
    const fn = heldOf(call["function"])
    return { id: call["id"], function: { name: fn["name"], arguments: fn["arguments"] } }
  })
  const spoken = message["content"] as string | null | undefined
  const content = typeof spoken === "string" ? stripReasoningDebris(spoken) : null
  return {
    choices: [
      {
        message: {
          content: content === "" ? null : content,
          ...(calls === undefined || calls.length === 0 ? {} : { tool_calls: calls }),
        },
        finish_reason: (choice["finishReason"] as string | null | undefined) ?? null,
      },
    ],
  } as unknown as Json
}

/** Wire snake → SDK camel for the two fields the library re-spells. */
const sdkMessagesOf = (messages: readonly { [key: string]: Json }[]): unknown[] =>
  messages.map((held) => {
    const out: { [key: string]: unknown } = { ...held }
    if (held["tool_call_id"] !== undefined) {
      out["toolCallId"] = held["tool_call_id"]
      delete out["tool_call_id"]
    }
    if (held["tool_calls"] !== undefined) {
      out["toolCalls"] = held["tool_calls"]
      delete out["tool_calls"]
    }
    return out
  })

export class OpenRouterModel implements Model {
  private readonly seat: OpenRouterSeat
  private readonly client: OpenRouter

  constructor(seat: OpenRouterSeat) {
    this.seat = seat
    this.client = new OpenRouter({
      apiKey: seat.key,
      ...(seat.fetch === undefined ? {} : { httpClient: new HTTPClient({ fetcher: seat.fetch as never }) }),
    })
  }

  async complete(context: Context): Promise<Completion> {
    const temperature = this.seat.temperature
    const tools = wireTools(context.tools, this.seat.tools)
    const started = Date.now()
    try {
      const result = await this.client.chat.send({
        chatRequest: {
          model: this.seat.wire,
          messages: sdkMessagesOf(wireMessages(context, this.seat.vision)),
          stream: false,
          ...(tools.length === 0 ? {} : { tools }),
          ...(temperature === undefined ? {} : { temperature }),
          ...(this.seat.maxOutput === undefined ? {} : { maxTokens: this.seat.maxOutput }),
        } as never,
      })
      const usage = heldOf(heldOf(result)["usage"])
      log.info("complete", {
        vendor: "openrouter",
        model: this.seat.wire,
        ms: Date.now() - started,
        ...(usage["promptTokens"] === undefined ? {} : { prompt: usage["promptTokens"], completion: usage["completionTokens"] }),
      })
      return readCompletion(wireOfResult(result))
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
