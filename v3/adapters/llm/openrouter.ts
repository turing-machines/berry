import OpenAI from "openai"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { fault } from "../../core/fault.ts"
import { canonicalJsonText } from "../../core/codec.ts"
import type { Llm, LlmConfig, LlmContext, LlmEvent, LlmPart } from "../../ports/llm.ts"
import { type Log, type Logger, nullLog } from "../../ports/log.ts"
import { ProviderText } from "./provider-text.ts"
import { StallGuard } from "./stall.ts"
import { mediaFromDelta } from "./media-delta.ts"
import { carrierOf, contentText } from "./wire-text.ts"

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

type WireMessage = { [k: string]: JsonValue }

const partText = (part: LlmPart, redact: (text: string) => string): JsonValue => {
  switch (part.kind) {
    case "text":
      return { type: "text", text: part.text }
    case "json":
      return { type: "text", text: canonicalJsonText(part.value) }
    case "structured":
      return { type: "text", text: `[${part.block}]\n${canonicalJsonText(part.view)}` }
    case "descriptor":
      return {
        type: "text",
        text: `[blob block ${part.block}: ${part.mediaType}, ${part.size} bytes — address this block id]`,
      }
    case "media": {
      // Modality lives at the wire: images ride the provider's vision
      // channel; textual media decodes as text; other binary states itself
      // honestly instead of pretending to be an image.
      if (part.mediaType.startsWith("image/")) {
        const base64 = Buffer.from(part.bytes).toString("base64")
        return { type: "image_url", image_url: { url: `data:${part.mediaType};base64,${base64}` } }
      }
      if (part.mediaType.startsWith("text/") || part.mediaType === "application/json") {
        try {
          const text = redact(new TextDecoder("utf-8", { fatal: true }).decode(part.bytes))
          return { type: "text", text: `[${part.mediaType} block ${part.block}]\n${text}` }
        } catch {
          // Mislabeled binary falls through to the descriptor line.
        }
      }
      return {
        type: "text",
        text: `[media block ${part.block}: ${part.mediaType}, ${part.bytes.byteLength} bytes — binary content, not projectable as text]`,
      }
    }
  }
}

const wireMessages = (context: LlmContext, redact: (text: string) => string): readonly WireMessage[] => {
  const messages: WireMessage[] = []
  for (const entry of context.system) {
    messages.push({ role: "system", content: entry })
  }
  let pendingCalls: { id: string; type: "function"; function: { name: string; arguments: string } }[] = []
  const flushCalls = (): void => {
    if (pendingCalls.length === 0) return
    messages.push({ role: "assistant", content: null, tool_calls: pendingCalls as unknown as JsonValue })
    pendingCalls = []
  }
  for (const message of context.messages) {
    switch (message.role) {
      case "system":
      case "user": {
        flushCalls()
        messages.push({ role: message.role, content: message.parts.map((part) => partText(part, redact)) as unknown as JsonValue })
        break
      }
      case "assistant": {
        flushCalls()
        const text = message.parts
          .map((part) => {
            const wire = partText(part, redact)
            return isJsonObject(wire) && wire["type"] === "text" ? String(wire["text"]) : "[media]"
          })
          .join("\n")
        messages.push({ role: "assistant", content: text })
        break
      }
      case "tool_call": {
        pendingCalls.push({
          id: message.call,
          type: "function",
          function: { name: message.tool, arguments: canonicalJsonText(message.input) },
        })
        break
      }
      case "tool_result": {
        flushCalls()
        const media = message.media?.map((part) => partText(part, redact))
        messages.push({
          role: "tool",
          tool_call_id: message.call,
          content:
            media === undefined
              ? canonicalJsonText(message.rendered)
              : ([{ type: "text", text: canonicalJsonText(message.rendered) }, ...media] as unknown as JsonValue),
        })
        break
      }
    }
  }
  flushCalls()
  return messages
}

/** The reasoning channel under the spellings providers publish it as. It
 * never becomes content: the machine reports thinking and stores nothing. */
const reasoningText = (delta: { [k: string]: unknown }): string | undefined => {
  for (const key of ["reasoning", "reasoning_content"]) {
    const value = delta[key]
    if (typeof value === "string" && value.length > 0) return value
    if (isJsonObject(value as JsonValue)) {
      const inner = (value as { [k: string]: JsonValue })["text"]
      if (typeof inner === "string" && inner.length > 0) return inner
    }
  }
  return undefined
}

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
          if (!progressed && Date.now() - started > thinkingWall) {
            throw fault("llm_timeout", {
              thinkingLimitMs: thinkingWall,
              detail: "the provider kept reasoning without producing any output",
            })
          }
          reasoned += thought.length
          yield { kind: "reasoning", delta: thought }
        }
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
        for (const item of (delta["tool_calls"] ?? []) as OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta.ToolCall[]) {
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
