import OpenAI from "openai"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { fault } from "../../core/fault.ts"
import type { Llm, LlmConfig, LlmContext, LlmEvent, LlmPart } from "../../ports/llm.ts"
import { type Log, type Logger, nullLog } from "../../ports/log.ts"
import { ProviderText } from "./provider-text.ts"
import { StallGuard } from "./stall.ts"
import { mediaFromDelta } from "./media-delta.ts"
import { carrierOf, contentText, reasoningText } from "./wire-text.ts"
import { CarryAssembler } from "./wire-carry.ts"
import { wireMessages } from "./wire-messages.ts"

/**
 * OpenRouter adapter (§7 LLM): authentication, provider wire format and
 * quirks stop here. Transport and stream decoding belong to the vendor SDK
 * (OpenRouter speaks the OpenAI protocol); this file owns only the Berry
 * projection: it groups the tool_call blocks of one pass into the provider's
 * single assistant call batch, follows them with results in call order, and
 * uses Berry BlockIds as reconstructed wire correlation.
 */
export type OpenRouterOptions = Readonly<{
  apiKey: string
  baseUrl?: string
  /** How long a stream may stay ALIVE without producing anything the
   * machine can use — reasoning that never reaches an answer. Absent
   * means five minutes; the wall is not reset by reasoning. */
  thinkingLimitMs?: number
  /** How long the provider may stay SILENT before the call is a fault:
   * the wait refreshes on every chunk, so a long generation that keeps
   * producing is never cut for its length. Reports llm_timeout (§7). */
  stallTimeoutMs?: number
  /** Composition's credential scrubber: applied to blob-borne text decoded
   * at this egress door; tape text arrives already clean. */
  redact?: (text: string) => string
  /** The diagnostic plane. This adapter is the LAST place the provider's
   * own output is whole; what it says here is the only outside account of
   * a stream that went wrong. */
  log?: Log
}>

/** How often a running stream says how far it has come. */
const PROGRESS_MS = 10_000

type PendingCall = { name: string; args: string }

export class OpenRouterLlm implements Llm {
  private readonly options: OpenRouterOptions
  private readonly client: OpenAI
  private readonly log: Logger

  constructor(options: OpenRouterOptions) {
    this.options = options
    this.log = (options.log ?? nullLog).channel("llm.openrouter")
    this.client = new OpenAI({
      apiKey: options.apiKey,
      baseURL: options.baseUrl ?? "https://openrouter.ai/api/v1",
    })
  }

  async *generate(config: LlmConfig, context: LlmContext, signal: AbortSignal): AsyncIterable<LlmEvent> {
    const stall = this.options.stallTimeoutMs ?? 120_000
    // Silence is the fault, not duration: every chunk refreshes the wait.
    const guard = new StallGuard(stall)
    const combined = AbortSignal.any([signal, guard.signal])

    const request: { [k: string]: JsonValue } = {
      model: config.model.model,
      messages: wireMessages(context, this.options.redact ?? ((text) => text)) as unknown as JsonValue,
      stream: true,
    }
    if (context.tools.length > 0) {
      request["tools"] = context.tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.input },
      })) as unknown as JsonValue
    }
    if (config.params !== undefined && isJsonObject(config.params)) {
      for (const key of Object.keys(config.params)) {
        request[key] = (config.params as { [k: string]: JsonValue })[key]!
      }
    }

    const log = this.log.child({ model: config.model.model })
    const asked = Date.now()
    log.info("request", () => ({
      // The two halves, never one ambiguous total: the machine's window,
      // and the standing entries this adapter puts in front of it. One line
      // reading `messages=5` beside the machine's `messages=2` sent a
      // reader hunting for three messages nobody wrote.
      system: context.system.length,
      messages: context.messages.length,
      tools: context.tools.length,
      // The size of what we are asking for: a window that grew past the
      // model's own wall fails as a provider error, and the number that
      // explains it is this one.
      characters: JSON.stringify(request["messages"]).length,
    }))

    let stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>
    try {
      stream = await this.client.chat.completions.create(
        request as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
        { signal: combined },
      )
    } catch (error) {
      guard.dispose()
      if (guard.stalled) {
        log.error("no response", { stallMs: stall, waitedMs: Date.now() - asked })
        throw fault("llm_timeout", { stallMs: stall, detail: "no response from the provider" })
      }
      const status = error instanceof OpenAI.APIError ? error.status : undefined
      log.error("request failed", {
        ...(status !== undefined ? { status } : {}),
        waitedMs: Date.now() - asked,
        error: error instanceof Error ? error : String(error),
      })
      throw fault("llm_request_failed", {
        ...(status !== undefined ? { status } : {}),
        detail: error instanceof Error ? error.message : String(error),
      })
    }

    const calls = new Map<number, PendingCall>()
    const words = new ProviderText()
    // The continuation carry: the reasoning this pass produces, kept in the
    // provider's own structure so a batch-bearing pass can hand it back.
    const carry = new CarryAssembler()
    // A stream can stay alive forever without producing anything the
    // machine can use — a reasoning model that never reaches its answer
    // holds the connection open while the surface shows one dead spinner.
    // Silence has a wall; so does aliveness without output.
    let progressed = false
    /** What the stream actually produced, for the one line that explains a
     * pass after the fact. Counted here because every hop after this one
     * is a projection. */
    let reasoned = 0
    let characters = 0
    let chunks = 0
    let firstAt: number | undefined
    /** A long generation and a hung one look identical on a terminal, and
     * the difference is the whole question an operator is asking. The
     * stream says how far it has come, on a wall clock — never per chunk,
     * which would drown the line it is meant to make visible. */
    let beatAt = Date.now()
    const started = Date.now()
    log.debug("stream open", { waitedMs: started - asked })
    const thinkingWall = this.options.thinkingLimitMs ?? 300_000
    try {
      for await (const chunk of stream) {
        // The provider is alive: the silence wait starts over.
        guard.refresh()
        chunks += 1
        if (Date.now() - beatAt >= PROGRESS_MS) {
          beatAt = Date.now()
          log.debug("streaming", { ms: beatAt - asked, chunks, characters, reasoned, calls: calls.size })
        }
        // The raw wire, before any reading of ours touches it — the only
        // account that is not derived from another. Five agreeing ledgers
        // could not name the hop that ate a greeting's first word; this
        // line named it in one run.
        if (log.enabled("trace")) log.trace("chunk", { raw: JSON.stringify(chunk) })
        const delta = carrierOf(chunk.choices[0])
        if (delta === undefined) continue
        // The reasoning channel, under every spelling providers use. It is
        // aliveness, not output: it moves the reported phase, keeps the
        // silence wait fresh, and never counts as progress.
        const thought = reasoningText(delta)
        if (thought !== undefined && thought.length > 0) {
          reasoned += thought.length
          yield { kind: "reasoning", delta: thought }
        }
        carry.push(delta)
        const content = contentText(delta["content"])
        if (content.length > 0) {
          progressed = true
          // THE FIRST WORDS, ONCE PER STREAM. Whether a lost opening word
          // was ever on the wire is the one question no counter can answer
          // after the fact, and one line settles it: present here and
          // absent from the record is ours; absent here is the provider's.
          if (firstAt === undefined) log.debug("first words", { at: chunks, text: content.slice(0, 40) })
          firstAt ??= Date.now()
          const text = words.push(content)
          if (text !== undefined) {
            characters += text.length
            yield { kind: "text", delta: text }
          }
        }
        for (const media of mediaFromDelta(delta)) {
          progressed = true
          yield { kind: "media", mediaType: media.mediaType, bytes: media.bytes }
        }
        const askedCalls = Array.isArray(delta["tool_calls"])
          ? (delta["tool_calls"] as OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta.ToolCall[])
          : []
        for (const item of askedCalls) {
          progressed = true
          const index = item.index ?? 0
          const pending = calls.get(index) ?? { name: "", args: "" }
          if (typeof item.function?.name === "string") pending.name += item.function.name
          if (typeof item.function?.arguments === "string") {
            pending.args += item.function.arguments
            // The one thing a surface cannot otherwise see: a model
            // writing a file into a call produces no text for as long as
            // the file takes, and a silent channel reads as a dead one.
            yield { kind: "drafting", characters: item.function.arguments.length }
          }
          calls.set(index, pending)
        }
        // ALIVENESS WITHOUT OUTPUT HAS A WALL, and the wall is TOTAL:
        // judged once per chunk, after this chunk's own progress was read,
        // whatever shape the chunk took. It used to be judged only on
        // reasoning deltas — a stream of keepalives, or of a reasoning
        // shape the reader did not know, refreshed the silence guard with
        // every arrival and never met any wall at all.
        // Its own code, not llm_timeout's: silence is the WIRE's failure
        // and earns a silent retry; aliveness without output is the
        // WINDOW's, and rerunning the same window unchanged can only end
        // the same way — the scheduler must tell the two apart.
        if (!progressed && Date.now() - started > thinkingWall) {
          throw fault("llm_no_progress", {
            thinkingLimitMs: thinkingWall,
            detail: "the stream stayed alive without producing any output",
          })
        }
      }
    } catch (error) {
      if (guard.stalled) {
        throw fault("llm_timeout", { stallMs: stall, detail: "the provider stopped sending mid-stream" })
      }
      throw error
    } finally {
      guard.dispose()
    }
    const tail = words.flush()
    if (tail !== undefined) {
      characters += tail.length
      yield { kind: "text", delta: tail }
    }

    log.info("stream closed", () => ({
      ms: Date.now() - asked,
      firstTextMs: firstAt === undefined ? undefined : firstAt - asked,
      chunks,
      characters,
      reasoned,
      calls: calls.size,
    }))
    // A pass that emitted calls will be continued, and the continuation
    // must return what the model reasoned to it (§7). A pass without calls
    // ends the turn; its reasoning leaves with the stream.
    if (calls.size > 0) {
      const value = carry.value()
      if (value !== undefined) yield { kind: "carry", value }
    }
    for (const index of [...calls.keys()].sort((a, b) => a - b)) {
      const pending = calls.get(index)!
      let input: JsonValue
      try {
        input = pending.args === "" ? {} : (JSON.parse(pending.args) as JsonValue)
      } catch {
        // Undecodable arguments stay a string; admission teaches the shape.
        input = pending.args
        log.warn("call arguments undecodable", { tool: pending.name, characters: pending.args.length })
      }
      log.debug("call", { tool: pending.name, characters: pending.args.length })
      yield { kind: "tool_call", tool: pending.name, input }
    }
  }
}
