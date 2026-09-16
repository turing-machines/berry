import Anthropic from "@anthropic-ai/sdk"
import type { MessageStreamParams } from "@anthropic-ai/sdk/resources/messages/messages"
import { setTimeout as delay } from "node:timers/promises"
import { isJsonObject, type Json } from "../../../utils/json.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import type { Logger, WireSink } from "../../../utils/log.ts"
import { REASONING_EFFORTS, contextInstructions, type AddressFormat, type ReasoningEffort, type Context, type Generation, type Model, type GenerationOptions, type ModalityDefinition, REASONING_WALL_REASON, REASONING_WALL_CAUSE, ModelUnavailable } from "../../../model.ts"
import { ANTHROPIC_ENDPOINT, AnthropicMedia, anthropicGeneration, anthropicMessages, anthropicTool, type AnthropicIdentity, type AssembledMessage } from "./anthropic-codec.ts"
import { assertRequestBytes, GENERATION_WALL, STREAM_IDLE, type LostCall } from "../generation-cuts.ts"
import { observeGeneration, type GenerationExchange } from "../model-diagnostics.ts"
import { RetryBackoff } from "../responses/retry-backoff.ts"

export type AnthropicModelOptions = Readonly<{
  key: string
  model: string
  /** The API's base URL; the vendor's own by default. */
  endpoint?: string
  maxOutput: number
  maxRequestBytes: number
  modalities?: ModalityDefinition
  addressFormat?: AddressFormat
  reasoningEffort?: ReasoningEffort
  reasoningFloor?: ReasoningEffort
  /** The reasoning wall in characters of hidden reasoning before the first visible block; see the Responses adapter. */
  reasoningWall?: number
  /** Maximum silence between substantive streamed deltas; default 60 seconds. */
  streamIdleMs?: number
  maxAttempts: number
  timeoutMs: number
  patienceMs?: number
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink
}>

/** The effort in the API's own words: Berry's seven steps onto the five the API takes; none leaves the model's default. */
const EFFORTS: Readonly<Record<ReasoningEffort, "low" | "medium" | "high" | "xhigh" | "max" | undefined>> = { none: undefined, minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" }
const HIDDEN_KEPT = 256 * 1024
const TRANSPORT_CODE = /^(?:UND_ERR_[A-Z_]+|E[A-Z]+)$/

const brokenTransport = (error: unknown): boolean => {
  if (error instanceof Anthropic.APIConnectionError) return true
  if (!(error instanceof Error)) return false
  const cause = error.cause
  if (cause instanceof Error && "code" in cause && typeof cause.code === "string" && TRANSPORT_CODE.test(cause.code)) return true
  return error instanceof TypeError && /fetch failed|terminated|network|socket/i.test(error.message)
}

/** A failure the next attempt may outlive: the API overloaded (529) or failing, the key rate limited, the connection
 * broken. The SDK's own retries are off: this loop is the one retry mechanism. */
const retryReason = (error: unknown): "rate" | "server" | "connection" | undefined => {
  if (brokenTransport(error)) return "connection"
  if (!(error instanceof Anthropic.APIError) || typeof error.status !== "number") return undefined
  if (error.status === 408 || error.status === 409 || error.status === 429) return "rate"
  if (error.status >= 500) return "server"
  return undefined
}

/** The API refused a replayed thinking block: the turn it rode changed, or the model is not the one that wrote it. */
const thinkingRefused = (error: unknown): boolean => error instanceof Anthropic.APIError && error.status === 400 && /thinking/i.test(error.message)

type Block = { type: string; text: string; thinking: string; signature: string; data: string; id: string; name: string; json: string; done: boolean }

const exchangeOf = (message: AssembledMessage): GenerationExchange => ({
  id: message.id, status: message.cut ?? message.stopReason, incomplete: message.cut ?? (message.stopReason === "max_tokens" ? "max_output_tokens" : undefined),
  calls: message.content.flatMap(block => isJsonObject(block) && block["type"] === "tool_use" ? [{ tool: String(block["name"]), argumentBytes: Buffer.byteLength(JSON.stringify(block["input"] ?? {})) }] : []),
  ...(message.usage === undefined ? {} : { usage: { inputTokens: message.usage.input + message.usage.cached + message.usage.created, outputTokens: message.usage.output, cachedTokens: message.usage.cached } }),
})

/** The direct road to Anthropic: the Messages API, streamed under the same walls as every other model, thinking left
 * adaptive and depth set by effort, the prompt cached at the instructions and at the newest user block, the model's
 * own turns replayed with their hidden reasoning, so a person with their own key runs the machine on Claude as it
 * is served, with no router between. */
export class AnthropicModel implements Model {
  readonly #options: AnthropicModelOptions
  readonly #identity: AnthropicIdentity

  constructor(options: AnthropicModelOptions) {
    for (const key of ["maxOutput", "maxRequestBytes", "maxAttempts", "timeoutMs"] as const) if (!Number.isSafeInteger(options[key]) || options[key] <= 0) throw new Error(`${key} must be a positive integer`)
    if (options.reasoningWall !== undefined && (!Number.isSafeInteger(options.reasoningWall) || options.reasoningWall <= 0)) throw new Error("reasoningWall must be a positive integer")
    if (options.streamIdleMs !== undefined && (!Number.isSafeInteger(options.streamIdleMs) || options.streamIdleMs <= 0)) throw new Error("streamIdleMs must be a positive integer")
    if (options.key === "") throw new Error("the Anthropic adapter requires a key")
    this.#options = options
    const media = new AnthropicMedia(options.modalities)
    if (!media.modalities.input.includes("text") || !media.modalities.output.includes("text")) throw new Error("the Messages adapter requires text input and output modalities")
    this.#identity = { model: options.model, endpoint: (options.endpoint ?? ANTHROPIC_ENDPOINT).replace(/\/$/, ""), modalities: media.modalities }
  }

  generate(context: Context, signal?: AbortSignal, generation?: GenerationOptions): Promise<Generation> {
    const options = this.#options
    const requested = generation?.reasoningEffort ?? options.reasoningEffort
    const applied = requested === undefined ? undefined
      : options.reasoningFloor !== undefined && REASONING_EFFORTS.indexOf(requested) < REASONING_EFFORTS.indexOf(options.reasoningFloor) ? options.reasoningFloor : requested
    return observeGeneration({ provider: "anthropic", model: options.model, context, fetch: options.fetch, ...(options.log === undefined ? {} : { log: options.log }), ...(options.wire === undefined ? {} : { wire: options.wire }), ...(signal === undefined ? {} : { signal }) }, async (fetch, log) => {
      log.debug("model.reasoning.effort", { requested: requested ?? "default", applied: applied ?? "default", floor: options.reasoningFloor ?? "unknown" })
      const client = new Anthropic({ apiKey: options.key, baseURL: this.#identity.endpoint, maxRetries: 0, timeout: options.timeoutMs, fetch })
      const patience = Math.min(options.patienceMs === undefined || options.patienceMs <= 0 ? Infinity : options.patienceMs, generation?.generationWallMs ?? Infinity)
      const started = performance.now()
      const backoff = new RetryBackoff()
      let thinking = true
      for (let attempt = 1; ; attempt++) {
        try {
          const request = this.#request(context, applied, thinking)
          assertRequestBytes(request, options.maxRequestBytes)
          const clocked = generation?.reasoningWallMs !== undefined || generation?.generationWallMs !== undefined
          const wall = clocked ? { ms: generation?.reasoningWallMs, totalMs: generation?.generationWallMs } : { chars: options.reasoningWall }
          const { message, generation: made } = await this.#streamed(client, request, wall, log, signal, started)
          return { exchange: exchangeOf(message), generation: made }
        } catch (error) {
          if (signal?.aborted === true) throw error
          // A refused thinking block is not a fault of the road: the turn stands by its words and the generation goes on.
          if (thinking && thinkingRefused(error)) { thinking = false; log.warn("model.thinking.dropped", { attempt, reason: error instanceof Error ? error.message.slice(0, 200) : String(error) }); continue }
          const reason = retryReason(error)
          const waitMs = backoff.delay(attempt, error instanceof Anthropic.APIError ? error.headers : undefined)
          if (reason === undefined || attempt >= options.maxAttempts || (Number.isFinite(patience) && performance.now() - started + waitMs > patience)) {
            if (reason !== undefined) throw new ModelUnavailable(error)
            throw error
          }
          log.warn("model.retry", { attempt, maxAttempts: options.maxAttempts, reason, waitMs, patienceMs: patience })
          await delay(waitMs, undefined, signal === undefined ? undefined : { signal })
        }
      }
    })
  }

  #request(context: Context, effort: ReasoningEffort | undefined, thinking: boolean): MessageStreamParams {
    const options = this.#options
    const format = options.addressFormat ?? "line"
    const tools = context.tools.map(tool => anthropicTool(tool, context.addresses, format))
    const depth = effort === undefined ? undefined : EFFORTS[effort]
    return {
      model: options.model, max_tokens: options.maxOutput,
      // The instructions are the frozen prefix: cached here, and again at the newest user block by the codec.
      system: [{ type: "text", text: contextInstructions(context, format), cache_control: { type: "ephemeral" } }],
      messages: anthropicMessages(context, this.#identity, format, { thinking }),
      ...(tools.length === 0 ? {} : { tools }),
      ...(context.toolChoice === "none" && tools.length > 0 ? { tool_choice: { type: "none" } } : {}),
      // Thinking is adaptive, its depth the effort's: none leaves the model's own default, so a model without thinking
      // runs bare and a model whose thinking cannot be turned off runs as it is.
      ...(effort === "none" ? {} : { thinking: { type: "adaptive", display: "summarized" }, ...(depth === undefined ? {} : { output_config: { effort: depth } }) }),
    }
  }

  /** One streamed generation under the walls: the same clocks as the Responses road, read on the Messages API's
   * events. The message is assembled here block by block, so a wall that ends the stream still yields what arrived:
   * the blocks done kept, a tool use whose input had not closed named as lost with its text as a draft. */
  async #streamed(client: Anthropic, request: MessageStreamParams, wall: Readonly<{ chars?: number | undefined; ms?: number | undefined; totalMs?: number | undefined }>, log: Logger, signal: AbortSignal | undefined, admitted: number): Promise<Readonly<{ message: AssembledMessage; generation: Generation }>> {
    const began = performance.now()
    const blocks = new Map<number, Block>()
    let id = ""
    let stopReason: string | undefined
    let stopDetails: AssembledMessage["stopDetails"]
    let usage: { input: number; cached: number; created: number; output: number } | undefined
    let hidden = 0, hiddenText = "", visible = false, visibleMs: number | undefined, events = 0, visibleChars = 0, final = false
    let lastEventAt = began, firstEventMs: number | undefined, maxGapMs = 0
    const spent = (): number => Math.round(performance.now() - began)
    const streamEnd = (end: string): void => log.debug("model.stream.end", () => ({ end, events, blocks: blocks.size, hiddenChars: hidden, visibleChars, ...(firstEventMs === undefined ? {} : { firstEventMs: Math.round(firstEventMs) }), maxGapMs: Math.round(Math.max(maxGapMs, performance.now() - lastEventAt)), ...(visibleMs === undefined ? {} : { visibleMs: Math.round(visibleMs) }), ms: spent() }))
    const seen = (): void => { if (!visible) { visible = true; visibleMs = performance.now() - began } }
    const assemble = (cut?: string): AssembledMessage => {
      const lost: LostCall[] = []
      const content: Json[] = []
      for (const block of [...blocks.entries()].sort(([a], [b]) => a - b).map(([, held]) => held)) {
        if (block.type === "text") content.push({ type: "text", text: block.text })
        else if (block.type === "thinking") content.push({ type: "thinking", thinking: block.thinking, signature: block.signature })
        else if (block.type === "redacted_thinking") content.push({ type: "redacted_thinking", data: block.data })
        else if (block.type === "tool_use") {
          let input: Json | undefined
          if (block.done) { try { input = block.json.trim() === "" ? {} : parseJson(block.json, { repair: false }) as Json } catch { input = undefined } }
          if (input === undefined || typeof input !== "object" || input === null || Array.isArray(input)) lost.push({ tool: block.name, argument: block.json })
          else content.push({ type: "tool_use", id: block.id, name: block.name, input })
        }
      }
      return { id, content, stopReason, stopDetails, usage, cut, ...(lost.length === 0 ? {} : { lost }) }
    }
    const reasoningWalled = (): Readonly<{ message: AssembledMessage; generation: Generation }> => {
      log.warn("model.reasoning.wall", { ...(wall.chars === undefined ? {} : { wall: wall.chars }), ...(wall.ms === undefined ? {} : { wallMs: wall.ms }), hidden, spentMs: spent() })
      streamEnd("reasoning_wall")
      return { message: { id, content: [], stopReason: undefined, cut: "reasoning_wall" }, generation: { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, cause: REASONING_WALL_CAUSE, ...(hiddenText === "" ? {} : { hidden: hiddenText }) } }
    }
    const walled = (cut: string): Readonly<{ message: AssembledMessage; generation: Generation }> => {
      log.warn("model.generation.wall", { wallMs: wall.totalMs, hidden, visible, completed: [...blocks.values()].filter(block => block.done).length, spentMs: spent() })
      streamEnd(cut)
      const message = assemble(cut)
      return { message, generation: anthropicGeneration(this.#identity, message) }
    }
    const clock = new AbortController()
    let fell: "reasoning" | "generation" | "idle" | undefined
    const fall = (which: "reasoning" | "generation" | "idle"): void => { if (fell === undefined) { fell = which; clock.abort() } }
    const left = (ms: number): number => Math.max(0, ms - (performance.now() - admitted))
    const timers: NodeJS.Timeout[] = []
    let idle: NodeJS.Timeout
    const progress = (): void => { clearTimeout(idle); idle = setTimeout(() => fall("idle"), this.#options.streamIdleMs ?? 60_000) }
    progress()
    if (wall.ms !== undefined) timers.push(setTimeout(() => { if (!visible) fall("reasoning") }, left(wall.ms)))
    if (wall.totalMs !== undefined) timers.push(setTimeout(() => fall("generation"), left(wall.totalMs)))
    try {
      const active = signal === undefined ? clock.signal : AbortSignal.any([signal, clock.signal])
      const stream = client.messages.stream(request, { signal: active })
      for await (const event of stream) {
        events += 1
        const at = performance.now()
        firstEventMs ??= at - began
        maxGapMs = Math.max(maxGapMs, at - lastEventAt)
        lastEventAt = at
        if (event.type === "message_start") {
          id = event.message.id
          const held = event.message.usage
          usage = { input: held.input_tokens, cached: held.cache_read_input_tokens ?? 0, created: held.cache_creation_input_tokens ?? 0, output: held.output_tokens }
        } else if (event.type === "content_block_start") {
          const block = event.content_block as unknown as Record<string, unknown>
          blocks.set(event.index, { type: String(block["type"]), text: typeof block["text"] === "string" ? block["text"] : "", thinking: typeof block["thinking"] === "string" ? block["thinking"] : "", signature: typeof block["signature"] === "string" ? block["signature"] : "", data: typeof block["data"] === "string" ? block["data"] : "", id: typeof block["id"] === "string" ? block["id"] : "", name: typeof block["name"] === "string" ? block["name"] : "", json: "", done: false })
        } else if (event.type === "content_block_delta") {
          const block = blocks.get(event.index)
          const delta = event.delta
          if (delta.type === "text_delta") { if (block !== undefined) block.text += delta.text; if (delta.text.length > 0) { visibleChars += delta.text.length; seen(); progress() } }
          else if (delta.type === "thinking_delta") { if (block !== undefined) block.thinking += delta.thinking; hidden += delta.thinking.length; if (hiddenText.length < HIDDEN_KEPT) hiddenText += delta.thinking.slice(0, HIDDEN_KEPT - hiddenText.length); if (delta.thinking.length > 0) progress() }
          else if (delta.type === "signature_delta") { if (block !== undefined) block.signature += delta.signature }
          else if (delta.type === "input_json_delta") { if (block !== undefined) block.json += delta.partial_json; if (delta.partial_json.length > 0) { visibleChars += delta.partial_json.length; seen(); progress() } }
        } else if (event.type === "content_block_stop") {
          const block = blocks.get(event.index)
          if (block !== undefined) { block.done = true; if (block.type === "text" || block.type === "tool_use") seen() }
          progress()
        } else if (event.type === "message_delta") {
          stopReason = event.delta.stop_reason ?? stopReason
          const details = (event.delta as unknown as Record<string, unknown>)["stop_details"]
          if (typeof details === "object" && details !== null) stopDetails = { category: typeof (details as Record<string, unknown>)["category"] === "string" ? (details as Record<string, string>)["category"] : undefined, explanation: typeof (details as Record<string, unknown>)["explanation"] === "string" ? (details as Record<string, string>)["explanation"] : undefined }
          const held = event.usage
          usage = { input: held.input_tokens ?? usage?.input ?? 0, cached: held.cache_read_input_tokens ?? usage?.cached ?? 0, created: held.cache_creation_input_tokens ?? usage?.created ?? 0, output: held.output_tokens }
        } else if (event.type === "message_stop") { final = true; streamEnd("message_stop"); break }
        if (!visible && wall.chars !== undefined && hidden > wall.chars) { stream.abort(); return reasoningWalled() }
      }
    } catch (error) {
      if (fell === undefined) { streamEnd("failed"); throw error }
    } finally {
      for (const timer of timers) clearTimeout(timer)
      clearTimeout(idle!)
    }
    if (final) { const message = assemble(); return { message, generation: anthropicGeneration(this.#identity, message) } }
    if (fell === "reasoning") return reasoningWalled()
    if (fell === "generation" || fell === "idle") return walled(fell === "idle" ? STREAM_IDLE : GENERATION_WALL)
    streamEnd("ended")
    throw new Anthropic.APIConnectionError({ message: `${this.#identity.model} stream ended before its final event` })
  }
}
