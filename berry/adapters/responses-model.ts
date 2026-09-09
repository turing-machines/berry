import OpenAI from "openai"
import type { Response, ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses"
import { setTimeout as delay } from "node:timers/promises"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Logger, WireSink } from "../utils/log.ts"
import { REASONING_EFFORTS, type ReasoningEffort, type Context, type Generation, type Model, type GenerationOptions, REASONING_WALL_REASON } from "../model.ts"
import { assertRequestBytes, responsesGeneration, responsesInput, responsesTool, ResponsesError, type ResponsesIdentity, GENERATION_WALL } from "./responses-codec.ts"
import { observeGeneration } from "./model-diagnostics.ts"

/** The wall's word: the rejection a wall-cut generation carries, spelled letter for letter as processor/processor.ts
 * names REASONING_WALL_REASON from the model contract; the processor counts it as a spiral. */

export type ResponsesModelOptions = Readonly<{
  provider: ResponsesIdentity["provider"]
  key: string
  model: string
  endpoint?: string
  maxOutput: number
  maxRequestBytes: number
  /** Whether the model takes image input; default true. */
  vision?: boolean
  reasoningEffort?: ReasoningEffort
  reasoningFloor?: ReasoningEffort
  /** The reasoning wall: characters of hidden reasoning one generation may spend before its first visible item.
   * Under a wall the generation streams; reasoning past the wall with nothing visible yet ends the generation as an
   * empty limited one, the spiral the processor rejects and the effort governor calms, at the wall's cost instead of
   * the output ceiling's. The generation's own reasoningWallMs is the same wall in the budget's unit, milliseconds
   * from the first hidden token; whichever is crossed first ends it. Absent both, the generation is one response.
   * Endpoints that do not stream hidden reasoning never reach the wall. */
  reasoningWall?: number
  upstream?: readonly string[]
  maxAttempts: number
  timeoutMs: number
  /** Wall bound on retrying a route, rate, server or connection failure with capped backoff; maxAttempts bounds
   * the count. Absent or 0, only the count bounds. The composition supplies the deployment's patience. */
  patienceMs?: number
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink
}>

const TYPES = ["null", "boolean", "number", "string", "array", "object"] as const
/** The hidden reasoning kept at a wall, at most this many characters: enough to continue from, never the window's size. */
const HIDDEN_KEPT = 256 * 1024
const schemaTypes = (schema: Json): readonly string[] => !isJsonObject(schema) ? TYPES
  : typeof schema["type"] === "string" ? [schema["type"]]
  : Array.isArray(schema["type"]) ? schema["type"].filter((value): value is string => typeof value === "string") : TYPES

/** Router upstreams may require explicit types even for unconstrained JSON values. */
const explicitSchema = (schema: Json): Json => {
  if (Array.isArray(schema)) return schema.map(explicitSchema)
  if (!isJsonObject(schema)) return schema
  const out: Record<string, Json> = { ...schema }
  if (isJsonObject(out["properties"])) out["properties"] = Object.fromEntries(Object.entries(out["properties"]).map(([key, value]) => [key, explicitSchema(value)]))
  if (out["items"] !== undefined) out["items"] = explicitSchema(out["items"])
  for (const key of ["anyOf", "oneOf", "allOf"]) if (Array.isArray(out[key])) out[key] = out[key].map(explicitSchema)
  if (isJsonObject(out["additionalProperties"])) out["additionalProperties"] = explicitSchema(out["additionalProperties"])
  if (out["type"] !== undefined) return out
  const valueType = (value: Json): string => value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value
  const types = out["const"] !== undefined ? [valueType(out["const"])] : Array.isArray(out["enum"]) ? out["enum"].map(valueType)
    : Array.isArray(out["anyOf"]) ? out["anyOf"].flatMap(schemaTypes)
    : out["properties"] !== undefined || out["additionalProperties"] !== undefined ? ["object"] : out["items"] !== undefined ? ["array"] : TYPES
  const unique = [...new Set(types)]
  out["type"] = unique.length === 1 ? unique[0]! : unique
  return out
}

const BACKOFF_CAP_MS = 30_000

/** A failure the next attempt may outlive: the router found no endpoint, the host is rate limited or failing, the
 * request timed out or the connection broke. The SDK's own retries are off: this loop is the one retry mechanism. */
const TRANSPORT_CODE = /^(?:UND_ERR_[A-Z_]+|E[A-Z]+)$/

/** A broken transport, however it surfaces: the SDK's wrapper, or the raw fetch failure undici throws with its cause code. */
const brokenTransport = (error: unknown): boolean => {
  if (error instanceof OpenAI.APIConnectionError) return true
  if (!(error instanceof Error)) return false
  const cause = error.cause
  if (cause instanceof Error && "code" in cause && typeof cause.code === "string" && TRANSPORT_CODE.test(cause.code)) return true
  return error instanceof TypeError && /fetch failed|terminated|network|socket/i.test(error.message)
}

/** The provider's own token count rides the generation: the fill of the model's window, measured by the model. */
const withUsage = (generation: Generation, completion: Response): Generation => {
  if (completion.usage == null) return generation
  const cached = completion.usage.input_tokens_details?.cached_tokens
  const reasoning = completion.usage.output_tokens_details?.reasoning_tokens
  return { ...generation, usage: { input: completion.usage.input_tokens, output: completion.usage.output_tokens, ...(Number.isSafeInteger(cached) && cached >= 0 ? { cached } : {}), ...(Number.isSafeInteger(reasoning) && reasoning >= 0 ? { reasoning } : {}) } }
}

const retryReason = (error: unknown, provider: ResponsesIdentity["provider"]): "route" | "rate" | "server" | "connection" | undefined => {
  if (brokenTransport(error)) return "connection"
  if (error instanceof ResponsesError) return error.code === "server_error" ? "server" : error.code === "rate_limit_exceeded" ? "rate" : undefined
  if (!(error instanceof OpenAI.APIError) || typeof error.status !== "number") return undefined
  if (provider === "openrouter" && error.status === 404 && /no endpoints found/i.test(error.message)) return "route"
  // A denial that names a policy of the provider, not a fault of the request, is a transient of the road (2026-09-09:
  // ten streams refused in one minute with "Access denied by security policy", every run ended at its first ask).
  if (error.status === 403 && /security policy|access denied/i.test(error.message)) return "rate"
  if (error.status === 408 || error.status === 409 || error.status === 429) return "rate"
  if (error.status >= 500) return "server"
  return undefined
}

export class ResponsesModel implements Model {
  readonly #options: ResponsesModelOptions
  readonly #identity: ResponsesIdentity
  readonly #client: OpenAI

  constructor(options: ResponsesModelOptions) {
    for (const key of ["maxOutput", "maxRequestBytes", "maxAttempts", "timeoutMs"] as const) if (!Number.isSafeInteger(options[key]) || options[key] <= 0) throw new Error(`${key} must be a positive integer`)
    if (options.reasoningWall !== undefined && (!Number.isSafeInteger(options.reasoningWall) || options.reasoningWall <= 0)) throw new Error("reasoningWall must be a positive integer")
    this.#options = options
    this.#identity = { provider: options.provider, model: options.model, endpoint: options.endpoint ?? (options.provider === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1"), vision: options.vision ?? true }
    this.#client = new OpenAI({ apiKey: options.key, baseURL: this.#identity.endpoint, maxRetries: 0, timeout: options.timeoutMs, fetch: options.fetch, logLevel: "off" })
  }

  generate(context: Context, signal?: AbortSignal, generation?: GenerationOptions): Promise<Generation> {
    const options = this.#options
    const requested = generation?.reasoningEffort ?? options.reasoningEffort
    // A protocol is not a capability. Unknown floors cannot establish that
    // disabling reasoning is legal; mandatory endpoints clamp to their floor.
    const reasoningEffort = requested === undefined ? undefined
      : options.reasoningFloor !== undefined && REASONING_EFFORTS.indexOf(requested) < REASONING_EFFORTS.indexOf(options.reasoningFloor) ? options.reasoningFloor
      : generation?.reasoningEffort === "none" && options.reasoningFloor === undefined ? undefined : requested
    return observeGeneration({ ...options, context, ...(signal === undefined ? {} : { signal }) }, async (fetch, log) => {
      log.debug("model.reasoning.effort", { requested: requested ?? "default", applied: reasoningEffort ?? "default", floor: options.reasoningFloor ?? "unknown" })
      const request: ResponseCreateParamsNonStreaming & Readonly<{ provider?: Readonly<{ order: readonly string[]; allow_fallbacks: false }> }> = {
        model: options.model, instructions: context.system, input: responsesInput(context, this.#identity),
        tools: context.tools.map(tool => responsesTool(tool, options.provider === "openrouter" ? explicitSchema(tool.parameters) as Readonly<Record<string, Json>> : tool.parameters)),
        store: false, truncation: "disabled", include: ["reasoning.encrypted_content"], max_output_tokens: options.maxOutput,
        ...(context.toolChoice === undefined ? {} : { tool_choice: context.toolChoice }),
        ...(reasoningEffort === undefined ? {} : { reasoning: { effort: reasoningEffort } }),
        ...(options.provider !== "openrouter" || options.upstream === undefined ? {} : { provider: { order: options.upstream, allow_fallbacks: false } }),
      }
      assertRequestBytes(request, options.maxRequestBytes)
      // The retries stand within the generation's wall, the run's remaining clock less the reserve, whatever the
      // patience says: a provider's outage under a deadline is waited out only while the run has clock (dna-assembly
      // 2026-09-10: a look's retries, patient for the whole deadline, ran 480 s past the run's end into the kill).
      const patience = Math.min(options.patienceMs === undefined || options.patienceMs <= 0 ? Infinity : options.patienceMs, generation?.generationWallMs ?? Infinity)
      const started = performance.now()
      for (let attempt = 1; ; attempt++) {
        try {
          const client = this.#client.withOptions({ fetch })
          const requestOptions = signal === undefined ? undefined : { signal }
          // one wall: under a clock the wall is the clock's share alone; the character wall stands only where no
          // clock does, since two walls fell every long thought at the shorter one whatever the budget held
          // (circuit-fibsqrt 2026-09-08: six character walls at 84 to 96 s while the clock allowed 152 to 358 s).
          const clocked = generation?.reasoningWallMs !== undefined || generation?.generationWallMs !== undefined
          if (options.reasoningWall !== undefined || clocked) return await this.#walled(client, request, clocked ? { ms: generation?.reasoningWallMs, totalMs: generation?.generationWallMs } : { chars: options.reasoningWall }, log, requestOptions)
          const completion = await client.responses.create(request, requestOptions)
          return { completion, generation: withUsage(responsesGeneration(this.#identity, completion), completion) }
        } catch (error) {
          const reason = retryReason(error, options.provider)
          const waitMs = Math.min(500 * 2 ** (attempt - 1), BACKOFF_CAP_MS)
          if (reason === undefined || signal?.aborted === true || attempt >= options.maxAttempts || (Number.isFinite(patience) && performance.now() - started + waitMs > patience)) throw error
          log.warn("model.retry", { attempt, maxAttempts: options.maxAttempts, reason, waitMs, patienceMs: patience })
          await delay(waitMs, undefined, signal === undefined ? undefined : { signal })
        }
      }
    })
  }

  /** One streamed generation under the reasoning wall. The final event carries the whole response, read by the same
   * codec as an unstreamed one; hidden reasoning past the wall before any visible item aborts the stream and stands
   * as an empty limited generation. The final event: a body that ends before it is a broken connection the retry loop
   * outlives, whether it ends at an event boundary or inside an event, which the SDK, parsing each event as it
   * arrives, surfaces as a syntax error. */
  async #walled(client: OpenAI, request: ResponseCreateParamsNonStreaming, wall: Readonly<{ chars?: number | undefined; ms?: number | undefined; totalMs?: number | undefined }>, log: Logger, requestOptions: Readonly<{ signal: AbortSignal }> | undefined): Promise<Readonly<{ completion: Response; generation: Generation }>> {
    const began = performance.now()
    const stream = await client.responses.create({ ...request, stream: true }, requestOptions)
    let hidden = 0
    let thinking: number | undefined
    let visible = false
    let visibleMs: number | undefined
    let events = 0
    let items = 0
    let id = ""
    let final: Response | undefined
    const done: unknown[] = []
    // The item in flight when the wall falls is handed to the codec incomplete, its argument as far as it came, so
    // the loss is named by tool and size and never repaired into a whole argument.
    const inFlight = new Map<number, Record<string, unknown>>()
    // The reasoning that streamed before a wall rests as data, within a bound: the wall loses nothing.
    let hiddenText = ""
    const streamEnd = (end: string): void => log.debug("model.stream.end", () => ({ end, events, items, hiddenChars: hidden, ...(visibleMs === undefined ? {} : { visibleMs: Math.round(visibleMs) }), ms: Math.round(performance.now() - began) }))
    try {
      for await (const event of stream) {
        events += 1
        if (event.type === "response.created") id = event.response.id
        else if (event.type === "response.reasoning_text.delta" || event.type === "response.reasoning_summary_text.delta") { hidden += event.delta.length; if (hiddenText.length < HIDDEN_KEPT) hiddenText += event.delta; thinking ??= performance.now() }
        else if (event.type === "response.output_item.added") {
          items += 1
          if (!visible && event.item.type !== "reasoning") { visible = true; visibleMs = performance.now() - began }
          if (event.item.type === "function_call") inFlight.set(event.output_index, { ...event.item, arguments: "", status: "incomplete" })
        }
        else if (event.type === "response.function_call_arguments.delta") {
          const item = inFlight.get(event.output_index)
          if (item !== undefined) item["arguments"] = `${String(item["arguments"])}${event.delta}`
        }
        else if (event.type === "response.output_item.done") { done.push(event.item); inFlight.delete(event.output_index) }
        else if (event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") { final = event.response; streamEnd(event.type); break }
        const thought = thinking === undefined ? 0 : performance.now() - thinking
        // the generation ends before the reserve: the whole generation, hidden or visible, is cut at the clock's
        // reserve, so the return still fits; a channel the wall does not see is no refuge (dna-assembly 2026-09-08:
        // 219 s of comment lines in a write_file argument at 143 s remaining, the call refused at zero).
        // The items that completed before the cut are the generation's, calls made and words kept; only the item
        // in flight is lost, and the codec names it.
        if (wall.totalMs !== undefined && performance.now() - began > wall.totalMs) {
          stream.controller.abort()
          log.warn("model.generation.wall", { wallMs: wall.totalMs, hidden, visible, completed: done.length, spentMs: Math.round(performance.now() - began) })
          streamEnd(GENERATION_WALL)
          const completion = { id, status: "incomplete", incomplete_details: { reason: GENERATION_WALL }, output: [...done, ...inFlight.values()] } as unknown as Response
          return { completion, generation: responsesGeneration(this.#identity, completion) }
        }
        if (!visible && ((wall.chars !== undefined && hidden > wall.chars) || (wall.ms !== undefined && thought > wall.ms))) {
          stream.controller.abort()
          log.warn("model.reasoning.wall", { ...(wall.chars === undefined ? {} : { wall: wall.chars }), ...(wall.ms === undefined ? {} : { wallMs: wall.ms }), hidden, thoughtMs: Math.round(thought) })
          streamEnd("reasoning_wall")
          const completion = { id, status: "incomplete", incomplete_details: { reason: "reasoning_wall" }, output: [] } as unknown as Response
          return { completion, generation: { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, ...(hiddenText === "" ? {} : { hidden: hiddenText }) } }
        }
      }
    } catch (error) {
      streamEnd("broken")
      if (brokenTransport(error)) throw error
      throw new OpenAI.APIConnectionError({ message: `${this.#identity.model} stream broke before its final event`, ...(error instanceof Error ? { cause: error } : {}) })
    }
    if (final === undefined) {
      streamEnd("ended")
      throw new OpenAI.APIConnectionError({ message: `${this.#identity.model} stream ended before its final event` })
    }
    return { completion: final, generation: withUsage(responsesGeneration(this.#identity, final), final) }
  }
}
