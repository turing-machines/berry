import { HTTPClient, OpenRouter } from "@openrouter/sdk"
import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../machine/compile.ts"
import type { Model, Sampling } from "../model/model.ts"
import { logOf } from "../infra/log.ts"
import type { ToolWire } from "./chat-wire.ts"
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
  /** Witnesses inject their own fetch; production uses the platform's. */
  fetch?: typeof globalThis.fetch
}>

type Held = { readonly [key: string]: unknown }

const heldOf = (value: unknown): Held => (typeof value === "object" && value !== null ? (value as Held) : {})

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
  return {
    choices: [
      {
        message: {
          content: (message["content"] as string | null | undefined) ?? null,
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

  async complete(context: Context, sampling: Sampling): Promise<Completion> {
    const temperature = sampling.temperature ?? this.seat.temperature
    const tools = wireTools(context.tools, this.seat.tools ?? [])
    const started = Date.now()
    try {
      const result = await this.client.chat.send({
        chatRequest: {
          model: this.seat.wire,
          messages: sdkMessagesOf(wireMessages(context)),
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
