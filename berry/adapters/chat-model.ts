import OpenAI from "openai"
import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../processor/compile.ts"
import { ContextOverflow } from "../processor/processor.ts"
import type { Model } from "../model/model.ts"
import type { Protocol } from "../model/catalog.ts"
import { logOf } from "../infra/log.ts"
import type { Vision } from "./chat-wire.ts"
import type { ToolWire } from "../processor/instructions.ts"
import { readCompletion, wireMessages, wireTools } from "./chat-wire.ts"

const log = logOf("wire")

/**
 * The chat-dialect seat: ONE adapter for every provider speaking the
 * chat-completions wire, carried by the `openai` library over each
 * provider's own REST face. What varies between providers is DATA, not
 * mechanism — the dialect table below is the whole difference, keyed by
 * the catalog's own protocol word. A vendor SDK once sat on the
 * openrouter row and its zod validation refused wire parts the REST
 * endpoint happily serves (a video_url part died 5 ms from home, never
 * reaching the network) — the machine speaks the wire, not a client
 * library's opinion of it.
 */

/** The openrouter row's own quirk, dying in its own row: some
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

/** The dialect table: everything one protocol spells differently from
 * another — the default endpoint, this endpoint's own output-cap word,
 * and the provider's own noise scrub. One row per catalog protocol; a
 * second spelling of any difference would let the seats drift. */
/** The seat's patience: a hung request becomes an error the loop's
 * carrier road owns — the SDK's own retries are disabled, one owner of
 * retry policy. */
const PATIENCE_MS = 240_000

/** The page fault's vendor spellings: each dialect words its window
 * refusal its own way; the signs map them all onto the ONE typed fault
 * the loop answers with the visibility cut. */
const OVERFLOW_SIGNS = /context[_ ](length|window)|maximum context|too many tokens|prompt is too long|input is too long|exceeds? .{0,24}context/i

const DIALECTS: Readonly<{ [protocol in Protocol]: Readonly<{ baseUrl?: string; cap: string; scrub?: (payload: Json) => Json }> }> = {
  // this endpoint caps output with max_completion_tokens; a baseUrl seats
  // any OpenAI-compatible server (vLLM, ollama) on the same row
  openai: { cap: "max_completion_tokens" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", cap: "max_tokens", scrub: debrided },
}

export type ChatSeat = Readonly<{
  protocol: Protocol
  key: string
  wire: string
  /** Endpoint override: the catalog's word wins over the dialect default. */
  baseUrl?: string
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

export class ChatModel implements Model {
  readonly protocol: Protocol
  private readonly seat: ChatSeat
  private readonly client: OpenAI

  constructor(seat: ChatSeat) {
    this.seat = seat
    this.protocol = seat.protocol
    const baseUrl = seat.baseUrl ?? DIALECTS[seat.protocol].baseUrl
    this.client = new OpenAI({
      apiKey: seat.key,
      timeout: PATIENCE_MS,
      maxRetries: 0,
      ...(baseUrl === undefined ? {} : { baseURL: baseUrl }),
      ...(seat.fetch === undefined ? {} : { fetch: seat.fetch }),
    })
  }

  async complete(context: Context, signal?: AbortSignal): Promise<Completion> {
    const seat = this.seat
    const dialect = DIALECTS[seat.protocol]
    const tools = wireTools(context.tools, seat.tools)
    const request: { [key: string]: unknown } = {
      model: seat.wire,
      messages: wireMessages(context, seat.vision),
      stream: false,
      ...(tools.length === 0 ? {} : { tools }),
      ...(seat.temperature === undefined ? {} : { temperature: seat.temperature }),
      ...(seat.maxOutput === undefined ? {} : { [dialect.cap]: seat.maxOutput }),
    }
    const started = Date.now()
    try {
      const response = await this.client.chat.completions.create(request as never, signal === undefined ? undefined : { signal })
      log.info("complete", {
        vendor: seat.protocol,
        model: seat.wire,
        ms: Date.now() - started,
        ...(response.usage === undefined || response.usage === null
          ? {}
          : { prompt: response.usage.prompt_tokens, completion: response.usage.completion_tokens }),
      })
      const payload = response as unknown as Json
      return readCompletion(dialect.scrub === undefined ? payload : dialect.scrub(payload))
    } catch (error) {
      log.fault("wire_failed", { vendor: seat.protocol, model: seat.wire, ms: Date.now() - started, hint: String(error).slice(0, 200) })
      const spelled = `${seat.protocol} ${seat.wire}: ${String(error).slice(0, 300)}`
      if (OVERFLOW_SIGNS.test(spelled)) throw new ContextOverflow(spelled) // the page fault, typed at the vendor boundary
      throw new Error(spelled)
    }
  }
}
