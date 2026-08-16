import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { fault } from "../../core/fault.ts"
import type { MediaPart, ModelConfig, ModelContext, ModelEvent, ModelUsage, ProjectedPart } from "../../ports/model.ts"
import { MODEL_MEDIA_UNSUPPORTED, MODEL_REJECTED } from "../../ports/model.ts"
import type { Log } from "../../ports/log.ts"

/**
 * The OpenAI chat wire dialect (§10.16-17) — the one protocol both
 * provider adapters speak. This module hides exactly how a composed
 * ModelContext renders to chat-completions messages and tools, and how
 * stream chunks fold back to ModelEvents. It is SDK-free and carries no
 * provider quirk: a provider's own absorbers enter through the one
 * variance seam, the content channel's LeadTransform.
 */

const renderParts = (parts: readonly ProjectedPart[]): string =>
  parts
    .flatMap((part) => {
      if (part.kind === "media") return [] // media never degrade to prose — they ride as content parts or fault (§10.5)
      if (part.kind === "text") return [part.text]
      if (part.kind === "json") return [JSON.stringify(part.value)]
      // §10.2: a raw block part can only mean projection never ran — the
      // dialect refuses instead of leaking an id the provider cannot read.
      throw fault("part_unprojected", { block: part.block, expected: "projected parts only (§10.2)" })
    })
    .join("\n")

/** The chat-completions content part alphabet this dialect can carry. */
export type WireContentPart =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "image_url"; image_url: Readonly<{ url: string }> }>
  | Readonly<{ type: "input_audio"; input_audio: Readonly<{ data: string; format: string }> }>
  | Readonly<{ type: "file"; file: Readonly<{ filename: string; file_data: string }> }>

/** §10.5: what this wire dialect can carry, and nothing more — an
 * accepted type the dialect has no shape for refuses before any request,
 * a deterministic teaching: composition claimed a modality this wire
 * cannot encode. */
const wireMediaPart = (part: MediaPart): WireContentPart => {
  const kind = part.mediaType.toLowerCase().split(";")[0]?.trim() ?? ""
  if (kind.startsWith("image/")) {
    return { type: "image_url", image_url: { url: `data:${kind};base64,${part.data}` } }
  }
  if (kind.startsWith("audio/")) {
    const subtype = kind.slice("audio/".length)
    const format = subtype === "mpeg" || subtype === "mp3" ? "mp3" : subtype === "wav" || subtype === "wave" || subtype === "x-wav" ? "wav" : subtype
    return { type: "input_audio", input_audio: { data: part.data, format } }
  }
  if (kind === "application/pdf") {
    return { type: "file", file: { filename: part.name ?? "attachment.pdf", file_data: `data:${kind};base64,${part.data}` } }
  }
  throw fault(MODEL_MEDIA_UNSUPPORTED, {
    mediaType: part.mediaType,
    carried: ["image/*", "audio/*", "application/pdf"],
    mend: "this wire dialect has no shape for the type; narrow the config's modalities, or route the bytes through a program",
  })
}

/** Content renders as one string until media ride along — then the
 * message becomes the content-part array the dialect defines. */
const renderContent = (parts: readonly ProjectedPart[]): string | readonly WireContentPart[] => {
  const media = parts.filter((part): part is MediaPart => part.kind === "media")
  const text = renderParts(parts)
  if (media.length === 0) return text
  return [...(text.length === 0 ? [] : [{ type: "text", text } as const]), ...media.map(wireMediaPart)]
}

export type WireMessage = Readonly<{
  role: "system" | "user" | "assistant" | "tool"
  content: string | readonly WireContentPart[]
  tool_calls?: readonly Readonly<{ id: string; type: "function"; function: Readonly<{ name: string; arguments: string }> }>[]
  tool_call_id?: string
  reasoning?: JsonValue
}>

/** §10.16: the call-correlation id the wire carries — the BlockId's
 * digest hex, exactly 64 chars of [a-f0-9]. Providers cap the call-id
 * field (OpenAI: 64) and constrain its charset, so the `sha256:` tag
 * stays home: a live machine's 71-char tagged id drew a deterministic
 * 400 on every pass. The digest alone stays unique and both correlation
 * sides derive it from the same block, so pairing cannot drift. */
const wireCallId = (id: string): string => (id.startsWith("sha256:") ? id.slice("sha256:".length) : id)

/**
 * §10.16: the adapter reconstructs each pass as the one assistant message
 * the provider saw — text, call batch and carry together, results
 * following in call order. The digest hex of the Berry BlockId supplies
 * wire correlation. §14.6:
 * only `tool` and `input` render back — `targets` is machine metadata and
 * never reaches the wire.
 */
export const wireMessages = (context: ModelContext): readonly WireMessage[] => {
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
        messages.push({ role: entry.message.role, content: renderContent(entry.projected) })
      }
    } else if ("rendered" in entry) {
      flush()
      // §15.9/§17.6: the enriched projection derived at context build is
      // the one provider-facing result — the adapter only serializes it.
      messages.push({ role: "tool", tool_call_id: wireCallId(entry.message.call), content: JSON.stringify(entry.rendered) })
      if (entry.media !== undefined && entry.media.length > 0) {
        // §10.3/§10.5: the continued read's media — this dialect's tool
        // role carries only text, so the bytes ride as one user message
        // right behind the result, named as the machine's own delivery.
        messages.push({
          role: "user",
          content: [
            { type: "text", text: `[machine] media of the sys_load result above (${entry.media.map((m) => m.name ?? m.mediaType).join(", ")}):` },
            ...entry.media.map(wireMediaPart),
          ],
        })
      }
    } else {
      if (pending === undefined) pending = { content: "", calls: [] }
      pending.calls.push({ id: wireCallId(entry.id), name: entry.message.tool as string, args: JSON.stringify(entry.message.input) })
    }
  }
  flush()

  if (context.carry !== null) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i] as WireMessage
      if (message.role === "assistant") {
        // §10.15/§10.16: the carry returns EXACTLY as the provider
        // streamed it — the fold already minted the provider-structured
        // object ({ reasoning }), so it spreads flat onto the pass's own
        // assistant message; a second wrapping (reasoning: { reasoning })
        // was silently dropped by every provider.
        messages[i] = isJsonObject(context.carry)
          ? { ...message, ...(context.carry as object) }
          : { ...message, reasoning: context.carry }
        break
      }
    }
  }

  messages.push({ role: "system", content: context.brief }) // §10.14: the transient tail
  return messages
}

const wireTools = (
  context: ModelContext,
): readonly Readonly<{ type: "function"; function: Readonly<{ name: string; description: string; parameters: JsonValue }> }>[] =>
  context.tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.input },
  }))

/** §10.18: the wire facts the machine owns — a `model/config` params
 * value tunes sampling and routing, never the request's aim: the model
 * is the admitted ref's, the messages are the composed context, the
 * tools are the projected table, and the stream — with its usage
 * accounting (§10.10) — is how the fold exists at all. A params key
 * naming one of these is dropped, never spread. */
const MACHINE_OWNED = new Set(["model", "messages", "tools", "stream", "stream_options"])

export type WireRequest = Readonly<{
  body: Readonly<{ [key: string]: unknown }>
  messages: readonly WireMessage[]
  tools: ReturnType<typeof wireTools>
}>

/** The one composition of a chat-completions request both adapters send —
 * body shape and the §10.18 params fence cannot drift between them. */
export const wireRequest = (config: ModelConfig, context: ModelContext): WireRequest => {
  const messages = wireMessages(context)
  const tools = wireTools(context)
  const params = isJsonObject(config.params) ? config.params : {}
  const tuning = Object.fromEntries(Object.entries(params).filter(([key]) => !MACHINE_OWNED.has(key)))
  return {
    messages,
    tools,
    body: {
      ...tuning,
      model: config.model.model,
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      stream: true,
      // §10.10: the provider's usage is the one exact token truth —
      // requested on every stream, delivered with the final chunk.
      stream_options: { include_usage: true },
    },
  }
}

/**
 * §10.13: the one classification of a thrown provider error, shared by
 * both adapters — SDK-free, read structurally from the error's `status`.
 * Transient classes (no status, timeout 408, throttle 429, 5xx) are the
 * wire's: `model_transport`, retried with a doubling delay. Any other
 * 4xx is the provider refusing the request itself — deterministic, an
 * unchanged retry ends identically forever — so it mints
 * `model_rejected` carrying the provider's own message, and the ladder
 * teaches from the first strike (a live machine spun "working" on a 400
 * for as long as anyone watched). An abort is the caller's, rethrown.
 */
export const providerFault = (error: unknown, signal?: AbortSignal): never => {
  if (signal?.aborted) throw error
  // A refusal may arrive MID-STREAM: the HTTP handshake succeeded, then
  // the provider's error event carries only a payload code — a live
  // context-length refusal wore no `status`, classified as the wire's,
  // and one deterministic 400 retried for twenty-four minutes.
  const numeric = (value: unknown): number | undefined => {
    if (typeof value === "number" && Number.isFinite(value)) return value
    if (typeof value === "string" && /^\d{3}$/.test(value)) return Number(value)
    return undefined
  }
  const shaped = typeof error === "object" && error !== null ? (error as { [key: string]: unknown }) : {}
  const payload = typeof shaped["error"] === "object" && shaped["error"] !== null ? (shaped["error"] as { [key: string]: unknown }) : {}
  const status = numeric(shaped["status"]) ?? numeric(shaped["code"]) ?? numeric(payload["code"]) ?? numeric(payload["status"])
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 400)
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    throw fault(MODEL_REJECTED, { status, message, mend: "the request itself was refused; an unchanged retry ends identically" })
  }
  throw fault("model_transport", { ...(status === undefined ? {} : { status }), message })
}

/** The one drive of a wire stream through a fold — both adapters yield
 * exactly these events; only the transport and the absorbers differ. */
export async function* foldStream(chunks: AsyncIterable<WireChunk>, fold: DeltaFold, log: Log): AsyncGenerator<ModelEvent> {
  for await (const chunk of chunks) {
    const events = fold.chunk(chunk)
    if (log.enabled("trace")) log.trace("delta", { kinds: events.map((e) => e.kind) })
    yield* events
  }
  const tail = fold.end()
  const shape = fold.shape()
  log.debug("stream end", shape) // an empty pass names its shape
  // A channel the fold does not consume must never vanish in silence —
  // the warn names the fields and their sizes, so a provider streaming
  // through an unread spelling convicts itself on the first pass.
  if (shape.dropped !== undefined) log.warn("stream dropped channels", { dropped: shape.dropped, finish: shape.finish })
  yield* tail
}

/** The transport surface `runChat` needs from a vendor SDK client —
 * structural, so the shared prologue never imports the SDK itself. */
export type ChatClient = Readonly<{
  chat: Readonly<{ completions: Readonly<{ create: (body: never, options: Readonly<{ signal: AbortSignal }>) => Promise<unknown> }> }>
}>

/** The one chat-request prologue both dialect adapters speak (§17.1):
 * compose the wire body, state the request once on the adapter channel,
 * open the stream and fold it. A caller whose zoo needs an absorber
 * wraps the folded events. This prologue was once copied into both
 * adapters — two spellings of the request gauge, one question. */
export async function* runChat(
  client: ChatClient,
  config: ModelConfig,
  context: ModelContext,
  signal: AbortSignal,
  log: Log,
  fold: DeltaFold,
  wrap?: (events: AsyncIterable<ModelEvent>) => AsyncIterable<ModelEvent>,
): AsyncGenerator<ModelEvent> {
  const { body, messages, tools } = wireRequest(config, context)
  log.info("request", () => ({
    model: config.model.model,
    messages: messages.length,
    chars: messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length), 0),
    tools: tools.length,
  }))
  try {
    const stream = await client.chat.completions.create(body as never, { signal })
    log.debug("stream open", { model: config.model.model })
    const events = foldStream(stream as unknown as AsyncIterable<WireChunk>, fold, log)
    yield* wrap === undefined ? events : wrap(events)
  } catch (error) {
    providerFault(error, signal) // §10.13: transient is the wire's, a 4xx refusal teaches
  }
}

/** The minimal chunk shape this dialect reads — kept local so the fold is
 * testable without the vendor SDK. `usage` rides the final chunk when
 * §10.10 accounting was requested; a provider that states it earlier is
 * read the same way, last word wins. */
export type WireChunk = Readonly<{
  choices?: readonly Readonly<{
    delta?: Readonly<{
      content?: string | null
      reasoning?: string | null
      /** §17: the second spelling of the same channel — several
       * providers stream reasoning as `reasoning_content`; one channel,
       * two names, read as one. */
      reasoning_content?: string | null
      /** §10.15: the STRUCTURED reasoning channel (OpenRouter) — the
       * canonical carry for models whose reasoning is opaque blocks; a
       * live minimax line streamed ~1000 chars per pass through it
       * while the fold read only the string spellings. */
      reasoning_details?: readonly JsonValue[] | null
      tool_calls?: readonly Readonly<{ index: number; function?: Readonly<{ name?: string; arguments?: string }> }>[]
    }> & { readonly [key: string]: unknown }
    finish_reason?: string | null
  }>[]
  usage?: Readonly<{
    prompt_tokens?: number
    completion_tokens?: number
    completion_tokens_details?: Readonly<{ reasoning_tokens?: number | null }> | null
  }> | null
}>

/**
 * The one variance seam (§10.17): a provider's absorber over the content
 * channel's opening. It receives the accumulated lead after each chunk
 * and answers the opened text — or undefined to keep holding while the
 * lead could still become residue. The fold owns the hold-and-flush
 * state; the provider owns only the decision.
 */
export type LeadTransform = (lead: string) => string | undefined

/** §10.10: the chat wire streams no live token counts — chunks carry
 * text, the exact usage arrives only with the final chunk. The live tick
 * is this one estimate over the accumulated characters, always computed
 * on the cumulative count (never summed per delta), and the terminal
 * usage is the provider's word that corrects it. */
const approxTokens = (chars: number): number => Math.ceil(chars / 4)

/**
 * The stream fold. Without a LeadTransform the content channel opens
 * verbatim on the first delta; with one, the provider's absorber decides
 * the opening and nothing else is ever touched — an account that can
 * only agree is not a check. A lead still held at stream end is content,
 * never residue: a swallowed lead would report a real stream as empty.
 */
export class DeltaFold {
  private readonly transform: LeadTransform | undefined
  private opened = false
  private lead = ""
  private reasoningChars = 0
  private reasoningText = ""
  private readonly reasoningDetails: JsonValue[] = []
  private detailChars = 0
  private textChars = 0
  private callChars = 0
  /** Distinct call INDICES — a provider streams one call across many
   * delta fragments, and a per-fragment count once logged exactly
   * double the real calls on every pass (an untrue gauge is worse
   * than none). */
  private readonly callIndices = new Set<number | undefined>()
  private usage: ModelUsage | null = null
  /** Channels the fold does not consume, counted by field — a silently
   * vanished delta is the same lie as a silent empty success: a live
   * pass burned ~80 output tokens invisible to every gauge, then
   * settled wordless-with-a-plan and slept. */
  private droppedByField: { [field: string]: number } = {}
  private finish: string | null = null

  constructor(transform?: LeadTransform) {
    this.transform = transform
  }

  chunk(chunk: WireChunk): readonly ModelEvent[] {
    const events: ModelEvent[] = []
    // §10.10: the provider's accounting — read from any chunk that
    // carries it (the usage-only final chunk has no delta), last wins.
    const usage = chunk.usage
    if (usage != null && typeof usage.prompt_tokens === "number" && typeof usage.completion_tokens === "number") {
      const reasoning = usage.completion_tokens_details?.reasoning_tokens
      this.usage = {
        input: usage.prompt_tokens,
        output: usage.completion_tokens,
        reasoning: typeof reasoning === "number" ? reasoning : null,
      }
    }
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason != null) this.finish = choice.finish_reason
    const delta = choice?.delta
    if (delta === undefined) return events
    // §10.10: one reasoning channel, two provider spellings — read as one.
    const reasoningDelta =
      typeof delta.reasoning === "string" && delta.reasoning.length > 0
        ? delta.reasoning
        : typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0
          ? delta.reasoning_content
          : undefined
    if (reasoningDelta !== undefined) {
      this.reasoningText += reasoningDelta
      this.reasoningChars += reasoningDelta.length
      events.push({ kind: "reasoning", tokens: approxTokens(this.reasoningChars) })
    }
    // §10.15: the structured channel accumulates for the CARRY — the
    // continuation must hand back exactly what the provider streamed.
    // The heartbeat rides it only when no string spelling flows, so the
    // tick never double-counts a pass that streams both.
    if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0) {
      this.reasoningDetails.push(...(delta.reasoning_details as JsonValue[]))
      for (const item of delta.reasoning_details) {
        if (isJsonObject(item)) {
          const text = typeof item["text"] === "string" ? item["text"] : typeof item["summary"] === "string" ? item["summary"] : ""
          this.detailChars += text.length
        }
      }
      if (this.reasoningChars === 0 && this.detailChars > 0) {
        events.push({ kind: "reasoning", tokens: approxTokens(this.detailChars) })
      }
    }
    // Anything else the delta carries is COUNTED, never silently gone.
    for (const [field, value] of Object.entries(delta)) {
      if (
        field === "content" ||
        field === "reasoning" ||
        field === "reasoning_content" ||
        field === "reasoning_details" ||
        field === "tool_calls" ||
        field === "role"
      )
        continue
      if (value == null) continue
      const size = typeof value === "string" ? value.length : JSON.stringify(value).length
      if (size === 0) continue
      this.droppedByField[field] = (this.droppedByField[field] ?? 0) + size
    }
    if (typeof delta.content === "string" && delta.content.length > 0) {
      const text = this.open(delta.content)
      if (text.length > 0) {
        this.textChars += text.length
        events.push({ kind: "text", delta: text })
      }
    }
    for (const call of delta.tool_calls ?? []) {
      this.callIndices.add(call.index)
      this.callChars += (call.function?.arguments ?? "").length
      events.push({
        kind: "call",
        index: call.index,
        tool: call.function?.name ?? "",
        inputDelta: call.function?.arguments ?? "",
        tokens: approxTokens(this.callChars),
      })
    }
    return events
  }

  end(): readonly ModelEvent[] {
    const events: ModelEvent[] = []
    if (!this.opened && this.lead.length > 0) {
      this.opened = true
      this.textChars += this.lead.length
      events.push({ kind: "text", delta: this.lead })
      this.lead = ""
    }
    // §10.15: the carry is EXACTLY what the provider streamed — the
    // structured channel is canonical when present (v3's proven shape:
    // the assistant message returns {content, tool_calls,
    // reasoning_details}); the string spelling carries otherwise.
    const carry: JsonValue | null =
      this.reasoningDetails.length > 0
        ? { reasoning_details: [...this.reasoningDetails] }
        : this.reasoningText.length > 0
          ? { reasoning: this.reasoningText }
          : null
    events.push({ kind: "end", carry, usage: this.usage })
    return events
  }

  /** What the stream actually carried — the empty pass stops being
   * invisible: a stall's log names the shape it kept receiving, the
   * provider's stated usage rides beside it, the terminal finish reason
   * tells a completed pass from a cut one, and every unconsumed channel
   * is counted by name instead of vanishing. */
  shape(): Readonly<{
    textChars: number
    reasoningChars: number
    calls: number
    usage: ModelUsage | null
    finish: string | null
    dropped?: Readonly<{ [field: string]: number }>
  }> {
    return {
      textChars: this.textChars,
      reasoningChars: this.reasoningChars,
      calls: this.callIndices.size,
      usage: this.usage,
      finish: this.finish,
      ...(Object.keys(this.droppedByField).length === 0 ? {} : { dropped: { ...this.droppedByField } }),
    }
  }

  private open(delta: string): string {
    if (this.opened) return delta
    if (this.transform === undefined) {
      this.opened = true
      return delta
    }
    this.lead += delta
    const out = this.transform(this.lead)
    if (out === undefined) return "" // the absorber holds — the lead could still become residue
    this.opened = true
    this.lead = ""
    return out
  }
}
