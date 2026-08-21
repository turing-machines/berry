import OpenAI from "openai"
import type { Json } from "../tape/hash.ts"
import type { Completion } from "../tape/block.ts"
import type { Context } from "../processor/compile.ts"
import { ContextOverflow } from "../processor/exceptions.ts"
import type { Model, Listener } from "../model/model.ts"
import type { Protocol } from "../model/catalog.ts"
import { logOf } from "../infra/log.ts"
import type { Vision } from "./chat-wire.ts"
import type { ToolDefinition } from "../processor/handler.ts"
import { foldStream, readCompletion, wireMessages, wireTools } from "./chat-wire.ts"

const log = logOf("wire")

/**
 * The chat-dialect model: ONE adapter for every provider speaking the
 * chat-completions wire, carried by the `openai` library over each
 * provider's own REST command. What varies between providers is DATA, not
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
const stripReasoningTags = (text: string): string =>
  text
    .replace(/<([a-z]+:)?think>[\s\S]*?<\/([a-z]+:)?think>/gi, "")
    .replace(/^\s*<\/([a-z]+:)?think>/i, "")
    .replace(/<([a-z]+:)?think>[\s\S]*$/i, "")
    .trim()

/** The quirk applied where the choice's content lives; everything else
 * passes to the one reader untouched. */
const stripped = (payload: Json): Json => {
  const held = payload as { choices?: { message?: { content?: unknown } }[] }
  const spoken = held.choices?.[0]?.message?.content
  if (typeof spoken !== "string") return payload
  const content = stripReasoningTags(spoken)
  const message = held.choices?.[0]?.message as { content?: unknown }
  message.content = content === "" ? null : content
  return payload
}

/** The dialect table: everything one protocol writes differently from
 * another — the default endpoint, this endpoint's own output-cap word,
 * and the provider's own noise scrub. One row per catalog protocol; a
 * second statement of any difference would let the models drift. */
/** The model's timeout: a hung request becomes an error the loop's
 * carrier road owns — the SDK's own retries are disabled, one owner of
 * retry policy. */
const TIMEOUT_MS = 240_000

/** The page fault's vendor notations: each dialect words its window
 * refusal its own way; the signs map them all onto the ONE typed fault
 * the loop answers with the window truncation. */
const OVERFLOW_SIGNS = /context[_ ](length|window)|maximum context|too many tokens|prompt is too long|input is too long|exceeds? .{0,24}context/i

const DIALECTS: Readonly<{ [protocol in Protocol]: Readonly<{ baseUrl?: string; cap: string; scrub?: (payload: Json) => Json }> }> = {
  // this endpoint caps output with max_completion_tokens; a baseUrl models
  // any OpenAI-compatible server (vLLM, ollama) on the same row
  openai: { cap: "max_completion_tokens" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", cap: "max_tokens", scrub: stripped },
}

export type ChatModelOptions = Readonly<{
  protocol: Protocol
  key: string
  wire: string
  /** Endpoint override: the catalog's word wins over the dialect default. */
  baseUrl?: string
  maxOutput?: number
  temperature?: number
  /** User tool wires configured at composition — they project beside the
   * machine instructions under the same mask. */
  tools?: readonly ToolDefinition[]
  /** The blob store reader for a model that reads media (§4 vision). */
  vision?: Vision
  /** The transient's watch (model/model.ts): hears the pass as it forms;
   * unwired, the pass still streams and the fold still assembles. */
  listener?: Listener
  /** Tests inject their own fetch; production uses the platform's. */
  fetch?: typeof globalThis.fetch
}>

export class ChatModel implements Model {
  readonly protocol: Protocol
  private readonly options: ChatModelOptions
  private readonly client: OpenAI

  constructor(options: ChatModelOptions) {
    this.options = options
    this.protocol = options.protocol
    const baseUrl = options.baseUrl ?? DIALECTS[options.protocol].baseUrl
    this.client = new OpenAI({
      apiKey: options.key,
      timeout: TIMEOUT_MS,
      maxRetries: 0,
      ...(baseUrl === undefined ? {} : { baseURL: baseUrl }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    })
  }

  /** ONE road: every pass STREAMS, and the fold assembles the very payload
   * the whole answer would have been — the step receives one Completion,
   * the watch hears it form. A stream torn after its first event is the
   * carrier's fault whole: never spliced, never restarted inside the pass
   * (two generations in one pass are unrepresentable) — the loop's own
   * redo re-runs the pass. */
  async complete(context: Context, signal?: AbortSignal): Promise<Completion> {
    const options = this.options
    const dialect = DIALECTS[options.protocol]
    const tools = wireTools(context.tools, options.tools)
    const request: { [key: string]: unknown } = {
      model: options.wire,
      messages: wireMessages(context, options.vision),
      stream: true,
      stream_options: { include_usage: true }, // the provider's final word on usage rides the last chunk
      ...(tools.length === 0 ? {} : { tools }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.maxOutput === undefined ? {} : { [dialect.cap]: options.maxOutput }),
    }
    const started = Date.now()
    options.listener?.({ kind: "start" }) // the request leaves: the pre-flow window opens
    try {
      const chunks = (await this.client.chat.completions.create(request as never, signal === undefined ? undefined : { signal })) as unknown as AsyncIterable<Json>
      const { payload, unconsumed } = await foldStream(chunks, options.listener)
      options.listener?.({ kind: "done" })
      if (Object.keys(unconsumed).length > 0) log.warn("stream_unconsumed", { vendor: options.protocol, model: options.wire, fields: unconsumed })
      const usage = (payload as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage
      log.info("complete", {
        vendor: options.protocol,
        model: options.wire,
        ms: Date.now() - started,
        ...(usage === undefined ? {} : { prompt: usage.prompt_tokens, completion: usage.completion_tokens }),
      })
      return readCompletion(dialect.scrub === undefined ? payload : dialect.scrub(payload))
    } catch (error) {
      options.listener?.({ kind: "abort" })
      log.fault("wire_failed", { vendor: options.protocol, model: options.wire, ms: Date.now() - started, hint: String(error).slice(0, 200) })
      const written = `${options.protocol} ${options.wire}: ${String(error).slice(0, 300)}`
      if (OVERFLOW_SIGNS.test(written)) throw new ContextOverflow(written) // the page fault, typed at the vendor boundary
      throw new Error(written)
    }
  }
}
