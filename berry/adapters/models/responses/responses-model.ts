import OpenAI from "openai"
import type { Response, ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses"
import { isJsonObject, type Json } from "../../../utils/json.ts"
import type { Logger, WireSink } from "../../../utils/log.ts"
import { REASONING_EFFORTS, contextInstructions, type AddressFormat, type ReasoningEffort, type Context, type Generation, type Model, type GenerationOptions, REASONING_WALL_REASON, REASONING_WALL_CAUSE } from "../../../model.ts"
import { assertRequestBytes, responsesGeneration, responsesInput, responsesTool, ResponsesError, type ResponsesIdentity, GENERATION_WALL, STREAM_IDLE } from "./responses-codec.ts"
import { observeGeneration, type GenerationExchange } from "../model-diagnostics.ts"
import { ResponsesMedia } from "./responses-media.ts"
import type { ModalityDefinition } from "../../../model.ts"
import { ResponsesDialect } from "./responses-dialect.ts"
import { brokenTransport, gatewayFailure, retried, statusReason, type RetryFailure } from "../retry.ts"

/** The wall's word: the rejection a wall-cut generation carries, spelled letter for letter as processor/processor.ts
 * names REASONING_WALL_REASON from the model contract; the processor counts it as a spiral. */

export type ResponsesModelOptions = Readonly<{
  provider: ResponsesIdentity["provider"]
  key: string
  authentication?: "none"
  model: string
  endpoint?: string
  maxOutput: number
  maxRequestBytes: number
  structuredOutput?: boolean
  /** Whether the model takes image input; default true. */
  modalities?: ModalityDefinition
  dialect?: ResponsesDialect
  addressFormat?: AddressFormat
  reasoningEffort?: ReasoningEffort
  reasoningFloor?: ReasoningEffort
  /** The reasoning wall: characters of hidden reasoning one generation may spend before its first visible item.
   * Under a wall the generation streams; reasoning past the wall with nothing visible yet ends the generation as an
   * empty limited one, the spiral the processor rejects and the effort governor calms, at the wall's cost instead of
   * the output ceiling's. The generation's own reasoningWallMs is the same wall in the budget's unit, milliseconds
   * from the request's first byte out with nothing visible yet, hidden tokens streaming or nothing at all; whichever
   * is crossed first ends it. Absent both, the generation is one response. Endpoints that do not stream hidden
   * reasoning reach the time wall only by silence. */
  reasoningWall?: number
  /** The longest silence of the wire a streamed generation may hold: no byte of the body within it, an event, a part
   * of one or a keep-alive comment, and the stream is dead. Default 60 seconds. */
  streamIdleMs?: number
  upstream?: readonly string[]
  maxAttempts: number
  timeoutMs: number
  /** Wall bound on retrying a route, rate, server or connection failure or a timeout with capped backoff; maxAttempts
   * bounds the count. Absent or 0, only the count bounds. The composition supplies the deployment's patience. */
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

/** An unconstrained array's items, spelled to a bounded depth: Google's host refuses an array node without items
 * (gemini-3.8-flash 2026-09-16: `parameters.properties[value].any_of[3].items: missing field` on every request that
 * offered `store`), and states a type on the items too. The hint ends at arrays of scalars and objects; the record's
 * own schema, not this spelling, admits the value. */
const anyItems = (depth: number): Json => depth === 0 ? { type: TYPES.filter(type => type !== "array") } : { type: [...TYPES], items: anyItems(depth - 1) }

/** Router upstreams may require explicit types even for unconstrained JSON values, and items on every array. */
const explicitSchema = (schema: Json): Json => {
  if (Array.isArray(schema)) return schema.map(explicitSchema)
  if (!isJsonObject(schema)) return schema
  const out: Record<string, Json> = { ...schema }
  if (isJsonObject(out["properties"])) out["properties"] = Object.fromEntries(Object.entries(out["properties"]).map(([key, value]) => [key, explicitSchema(value)]))
  if (out["items"] !== undefined) out["items"] = explicitSchema(out["items"])
  for (const key of ["anyOf", "oneOf", "allOf"]) if (Array.isArray(out[key])) out[key] = out[key].map(explicitSchema)
  if (isJsonObject(out["additionalProperties"])) out["additionalProperties"] = explicitSchema(out["additionalProperties"])
  if (out["type"] === undefined) {
    const valueType = (value: Json): string => value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value
    const types = out["const"] !== undefined ? [valueType(out["const"])] : Array.isArray(out["enum"]) ? out["enum"].map(valueType)
      : Array.isArray(out["anyOf"]) ? out["anyOf"].flatMap(schemaTypes)
      : out["properties"] !== undefined || out["additionalProperties"] !== undefined ? ["object"] : out["items"] !== undefined ? ["array"] : TYPES
    const unique = [...new Set(types)]
    out["type"] = unique.length === 1 ? unique[0]! : unique
  }
  if (out["items"] === undefined && schemaTypes(out).includes("array")) out["items"] = anyItems(1)
  return out
}

/** A broken transport, however it surfaces: the SDK's wrapper, or the raw fetch failure undici throws with its cause code. */
const broken = (error: unknown): boolean => error instanceof OpenAI.APIConnectionError || brokenTransport(error)

/** The provider's own token count rides the generation: the fill of the model's window, measured by the model. */
const withUsage = (generation: Generation, completion: Response, model: string): Generation => {
  if (completion.usage == null) return generation
  const cached = completion.usage.input_tokens_details?.cached_tokens
  const reasoning = completion.usage.output_tokens_details?.reasoning_tokens
  return { ...generation, usage: { input: completion.usage.input_tokens, output: completion.usage.output_tokens, ...(Number.isSafeInteger(cached) && cached >= 0 ? { cached } : {}), ...(Number.isSafeInteger(reasoning) && reasoning >= 0 ? { reasoning } : {}), model } }
}

/** How much of a call's argument text the progress carries: where a call names its subject. */
const PROGRESS_HEAD = 300
/** How much of the note before a call it carries: what the work stream shows of a note. */
const PROGRESS_NOTE = 600

/** The characters an output item carries, whatever its type spells them as: a message's or a reasoning's parts, a call's arguments. */
const outputChars = (item: unknown): number => {
  const value = item as Readonly<{ arguments?: unknown; content?: unknown; summary?: unknown }>
  const parts = [...(Array.isArray(value.content) ? value.content : []), ...(Array.isArray(value.summary) ? value.summary : [])] as readonly Readonly<{ text?: unknown; refusal?: unknown }>[]
  return (typeof value.arguments === "string" ? value.arguments.length : 0) + parts.reduce((sum, part) => sum + (typeof part.text === "string" ? part.text.length : 0) + (typeof part.refusal === "string" ? part.refusal.length : 0), 0)
}

/** The exchange in the fold's words: the completion's identity and status, each call's raw argument bytes, the count. */
const responsesExchange = (completion: Response): GenerationExchange => ({
  id: completion.id, status: completion.status, incomplete: completion.incomplete_details?.reason,
  calls: (completion.output ?? []).flatMap(item => item.type === "function_call" ? [{ tool: item.name, argumentBytes: Buffer.byteLength(item.arguments) }] : []),
  output: (completion.output ?? []).slice(0, 16).map(item => `${item.type}:${outputChars(item)}`),
  ...(completion.usage == null ? {} : { usage: { inputTokens: completion.usage.input_tokens, outputTokens: completion.usage.output_tokens, totalTokens: completion.usage.total_tokens, cachedTokens: completion.usage.input_tokens_details?.cached_tokens, reasoningTokens: completion.usage.output_tokens_details?.reasoning_tokens } }),
})

/** What a next attempt may outlive on this road: the router found no endpoint, the host is rate limited or failing,
 * the response's head did not come within the SDK's clock or the connection broke. The SDK's own retries are off: the
 * shared loop is the one retry mechanism. A replay the gateway cannot resolve (its first attempt's outcome unknown,
 * left to recovery) is waited out like a rate limit and continues under a fresh operation identity, as does an
 * attempt the gateway says a next one may outlive, in an error's body or in the error frame that ends its stream
 * (`gatewayFailure`); what the gateway calls final is final. A stream is
 * assembled here and handed downstream only whole, so one that broke before its final event has delivered nothing
 * and is generated again; a wall's fall is a result, never a failure, and does not come here. */
const failure = (error: unknown, provider: ResponsesIdentity["provider"]): RetryFailure | undefined => {
  const headers = error instanceof OpenAI.APIError ? error.headers : undefined
  const gateway = error instanceof OpenAI.APIError ? gatewayFailure(error.status, error.error, headers) : undefined
  if (gateway !== undefined) return gateway
  if (error instanceof OpenAI.APIError && isJsonObject(error.error) && error.error["retryable"] === false) return undefined
  if (error instanceof OpenAI.APIConnectionTimeoutError) return { reason: "timeout" }
  if (broken(error)) return { reason: "connection" }
  if (error instanceof ResponsesError) return error.code === "server_error" ? { reason: "server" } : error.code === "rate_limit_exceeded" ? { reason: "rate" } : undefined
  if (!(error instanceof OpenAI.APIError) || typeof error.status !== "number") return undefined
  if (provider === "openrouter" && error.status === 404 && /no endpoints found/i.test(error.message)) return { reason: "route", headers }
  // A denial that names a policy of the provider, not a fault of the request, is a transient of the road (2026-09-09:
  // ten streams refused in one minute with "Access denied by security policy", every run ended at its first ask).
  if (error.status === 403 && /security policy|access denied/i.test(error.message)) return { reason: "rate", headers }
  const reason = statusReason(error.status)
  return reason === undefined ? undefined : { reason, headers }
}

/** Only failures while obtaining the next stream event are transport failures.
 * Consumer code executes outside this catch and retains its own error identity. */
async function* responseEvents<T>(stream: AsyncIterable<T>, model: string, signal: AbortSignal): AsyncGenerator<T> {
  const iterator = stream[Symbol.asyncIterator]()
  try {
    for (;;) {
      let next: IteratorResult<T>
      try { next = await iterator.next() } catch (error) {
        if (error instanceof OpenAI.APIError || signal.aborted || broken(error)) throw error
        throw new OpenAI.APIConnectionError({ message: `${model} stream broke before its final event`, ...(error instanceof Error ? { cause: error } : {}) })
      }
      if (next.done) return
      yield next.value
    }
  } finally { await iterator.return?.() }
}

export class ResponsesModel implements Model {
  readonly #options: ResponsesModelOptions
  readonly #identity: ResponsesIdentity
  readonly #dialect: ResponsesDialect
  readonly #client: OpenAI

  constructor(options: ResponsesModelOptions) {
    for (const key of ["maxOutput", "maxRequestBytes", "maxAttempts", "timeoutMs"] as const) if (!Number.isSafeInteger(options[key]) || options[key] <= 0) throw new Error(`${key} must be a positive integer`)
    if (options.reasoningWall !== undefined && (!Number.isSafeInteger(options.reasoningWall) || options.reasoningWall <= 0)) throw new Error("reasoningWall must be a positive integer")
    if (options.streamIdleMs !== undefined && (!Number.isSafeInteger(options.streamIdleMs) || options.streamIdleMs <= 0)) throw new Error("streamIdleMs must be a positive integer")
    this.#options = options
    this.#dialect = options.dialect ?? new ResponsesDialect()
    this.#identity = { provider: options.provider, model: options.model, endpoint: options.endpoint ?? (options.provider === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1"), modalities: new ResponsesMedia(options).modalities }
    if (!this.#identity.modalities!.input.includes("text") || !this.#identity.modalities!.output.includes("text")) throw new Error("the Responses machine requires text input and output modalities")
    // The SDK requires a key at construction even for an unauthenticated local
    // endpoint. Explicitly omitting Authorization prevents its sentinel escaping.
    this.#client = new OpenAI({ apiKey: options.authentication === "none" ? "unused" : options.key,
      ...(options.authentication === "none" ? { defaultHeaders: { Authorization: null } } : {}),
      baseURL: this.#identity.endpoint, maxRetries: 0, timeout: options.timeoutMs, fetch: options.fetch, logLevel: "off" })
  }

  generate(context: Context, signal?: AbortSignal, generation?: GenerationOptions): Promise<Generation> {
    const options = this.#options
    // One logical generation, including transport retries. No identity is reused by a new generation; a replay the
    // gateway cannot resolve (its first attempt's outcome unknown, left to recovery) continues under a fresh one.
    const dialect = this.#dialect.bind(context.tools)
    const requested = generation?.reasoningEffort ?? options.reasoningEffort
    // A protocol is not a capability. Unknown floors cannot establish that
    // disabling reasoning is legal; mandatory endpoints clamp to their floor.
    const reasoningEffort = requested === undefined ? undefined
      : options.reasoningFloor !== undefined && REASONING_EFFORTS.indexOf(requested) < REASONING_EFFORTS.indexOf(options.reasoningFloor) ? options.reasoningFloor
      : generation?.reasoningEffort === "none" && options.reasoningFloor === undefined ? undefined : requested
    return observeGeneration({ ...options, context, ...(signal === undefined ? {} : { signal }) }, async (fetch, log) => {
      const { completion, generation: made } = await this.#attempts(context, fetch, log, signal, generation, dialect, requested, reasoningEffort)
      return { exchange: responsesExchange(completion), generation: made }
    })
  }

  async #attempts(context: Context, fetch: typeof globalThis.fetch, log: Logger, signal: AbortSignal | undefined, generation: GenerationOptions | undefined, dialect: ResponsesDialect, requested: ReasoningEffort | undefined, reasoningEffort: ReasoningEffort | undefined): Promise<Readonly<{ completion: Response; generation: Generation }>> {
    const options = this.#options
    {
      log.debug("model.reasoning.effort", { requested: requested ?? "default", applied: reasoningEffort ?? "default", floor: options.reasoningFloor ?? "unknown" })
      const schema = options.structuredOutput === true ? context.responseSchema : undefined
      if (schema !== undefined && !isJsonObject(schema)) throw new Error("native structured output requires an object JSON Schema")
      const request: ResponseCreateParamsNonStreaming & Readonly<{ provider?: Readonly<{ order?: readonly string[]; allow_fallbacks?: false; require_parameters?: true }> }> = {
        model: options.model, instructions: contextInstructions(context, options.addressFormat), input: responsesInput(context, this.#identity, options.addressFormat, dialect),
        tools: context.tools.map(tool => responsesTool(tool, options.provider === "openrouter" ? explicitSchema(dialect.parameters(tool)) as Readonly<Record<string, Json>> : dialect.parameters(tool), context.addresses, options.addressFormat)),
        ...(options.provider === "openrouter" ? { modalities: this.#identity.modalities!.output } : {}),
        store: false, truncation: "disabled", include: ["reasoning.encrypted_content"], max_output_tokens: options.maxOutput,
        ...(context.toolChoice === undefined ? {} : { tool_choice: context.toolChoice }),
        ...(reasoningEffort === undefined ? {} : { reasoning: { effort: reasoningEffort } }),
        ...(schema === undefined ? {} : { text: { format: { type: "json_schema", name: "result", schema, strict: true } } }),
        ...(options.provider !== "openrouter" || options.upstream === undefined && schema === undefined ? {} : { provider: {
          ...(options.upstream === undefined ? {} : { order: options.upstream, allow_fallbacks: false }),
          ...(schema === undefined ? {} : { require_parameters: true }),
        } }),
        // A document always reaches the model on the router road: the model's own reader where it has one, the router's free
        // text extraction otherwise; OCR is never bought silently.
        ...(options.provider === "openrouter" && context.messages.some(message => message.content.some(part => part.kind === "data" && part.mediaType === "application/pdf"))
          ? { plugins: [{ id: "file-parser", pdf: { engine: this.#identity.modalities!.input.includes("file") ? "native" : "pdf-text" } }] } : {}),
      }
      assertRequestBytes(request, options.maxRequestBytes)
      // The retries stand within the generation's wall, the run's remaining clock less the reserve, whatever the
      // patience says: a provider's outage under a deadline is waited out only while the run has clock (dna-assembly
      // 2026-09-10: a look's retries, patient for the whole deadline, ran 480 s past the run's end into the kill).
      const patienceMs = Math.min(options.patienceMs === undefined || options.patienceMs <= 0 ? Infinity : options.patienceMs, generation?.generationWallMs ?? Infinity)
      const admitted = performance.now()
      // one wall: under a clock the wall is the clock's share alone; the character wall stands only where no
      // clock does, since two walls fell every long thought at the shorter one whatever the budget held
      // (circuit-fibsqrt 2026-09-08: six character walls at 84 to 96 s while the clock allowed 152 to 358 s).
      const clocked = generation?.reasoningWallMs !== undefined || generation?.generationWallMs !== undefined
      const wall = options.reasoningWall !== undefined || options.streamIdleMs !== undefined || clocked ? clocked ? { ms: generation?.reasoningWallMs, totalMs: generation?.generationWallMs } : { chars: options.reasoningWall } : undefined
      // One logical generation is one operation: the loop keeps its identity across the attempts, so a retry cannot
      // mint a second paid operation, and rotates it only when the road's policy says the identity is spent.
      return retried(async (_attempt, _signal, operation) => {
        if (wall !== undefined) return await this.#walled(fetch, request, wall, log, signal, admitted, operation, dialect, generation?.progress)
        const completion = await this.#client.withOptions({ fetch }).responses.create(request, { headers: { "Idempotency-Key": operation }, ...(signal === undefined ? {} : { signal }) })
        return { completion, generation: withUsage(responsesGeneration(this.#identity, completion, dialect), completion, options.model) }
      }, { maxAttempts: options.maxAttempts, patienceMs, failure: error => failure(error, options.provider), signal, log })
    }
  }

  /** One streamed generation under the walls. The final event carries the whole response, read by the same codec as
   * an unstreamed one. The walls are clocks: each falls at its time whether the stream speaks or not, from the request's
   * first byte out and from the generation's admission across its attempts, so a provider that shows nothing is walled
   * like a hidden spiral (2026-09-09: four streams silent for 307 to 389 s under a wall of 120 s, bounded by nothing
   * but the transport) and a retry inherits the clock its broken stream spent. Nothing visible by the reasoning wall
   * ends the generation as an empty limited one, the reasoning that streamed kept as data; the generation wall cuts it
   * whole, the items done kept and the one in flight handed to the codec incomplete, its argument as far as it came, so
   * the loss is named by tool and size and never repaired into a whole argument. The character wall is a count, read on
   * the events that carry it. The idle wall alone is no clock of the generation's: it is the wire's silence, fed by
   * every byte of the body, and what a provider may take to write is the generation wall's to bound. A body that ends
   * before its final event is a broken connection the retry loop outlives, whether it ends at an event boundary or
   * inside an event, which the SDK, parsing each event as it arrives, surfaces as a syntax error. */
  async #walled(fetch: typeof globalThis.fetch, request: ResponseCreateParamsNonStreaming, wall: Readonly<{ chars?: number | undefined; ms?: number | undefined; totalMs?: number | undefined }>, log: Logger, signal: AbortSignal | undefined, admitted: number, operation: string, dialect: ResponsesDialect, progress?: GenerationOptions["progress"]): Promise<Readonly<{ completion: Response; generation: Generation }>> {
    const began = performance.now()
    // What the stream is making, told to whoever watches in the shape the step will land in: the note before the
    // calls and each call the stream has named. A listener's fault is its own and never the generation's.
    const forming = new Map<number, { tool: string; text: string }>()
    let said = ""
    const making = (): void => {
      if (progress === undefined) return
      const calls = [...forming.values()].map(call => ({ tool: call.tool, chars: call.text.length, head: call.text.slice(0, PROGRESS_HEAD) }))
      try { progress({ thinking: hidden, ...(calls.length > 0 && said.trim() !== "" ? { text: said.slice(0, PROGRESS_NOTE) } : {}), calls }) } catch { /* the watcher's */ }
    }
    let hidden = 0
    let visible = false
    let visibleMs: number | undefined
    let events = 0
    let chunks = 0
    let lastEvent: string | undefined
    let items = 0
    let id = ""
    let final: Response | undefined
    const done: unknown[] = []
    const inFlight = new Map<number, Record<string, unknown>>()
    // The reasoning that streamed before a wall rests as data, within a bound: the wall loses nothing.
    let hiddenText = ""
    // The stream's progress, for the folds: the wait for its first event, its longest silence and the visible
    // characters it delivered, so a trickle and a stall are numbers and not a reading of the wall's fall.
    let lastEventAt = began
    let firstEventMs: number | undefined
    let maxGapMs = 0
    let visibleChars = 0
    const spent = (): number => Math.round(performance.now() - began)
    // What a fallen wall says of its stream, at the level a production log keeps: the events that came, the body's
    // chunks, keep-alives among them, the longest gap between events and the last event's type, so a dead stream
    // (no chunks since) is told from a silent writer (chunks and no events) without the wire.
    const streamFacts = (): Record<string, Json> => ({ events, chunks, maxGapMs: Math.round(Math.max(maxGapMs, performance.now() - lastEventAt)), ...(lastEvent === undefined ? {} : { lastEvent }) })
    const streamEnd = (end: string): void => log.debug("model.stream.end", () => ({ end, ...streamFacts(), items, hiddenChars: hidden, visibleChars, ...(firstEventMs === undefined ? {} : { firstEventMs: Math.round(firstEventMs) }), ...(visibleMs === undefined ? {} : { visibleMs: Math.round(visibleMs) }), ms: spent() }))
    const reasoningWalled = (): Readonly<{ completion: Response; generation: Generation }> => {
      log.warn("model.reasoning.wall", { ...(wall.chars === undefined ? {} : { wall: wall.chars }), ...(wall.ms === undefined ? {} : { wallMs: wall.ms }), hidden, spentMs: spent(), ...streamFacts() })
      streamEnd("reasoning_wall")
      const completion = { id, status: "incomplete", incomplete_details: { reason: "reasoning_wall" }, output: [] } as unknown as Response
      return { completion, generation: { items: [], finishReason: "limit", limit: REASONING_WALL_REASON, cause: REASONING_WALL_CAUSE, ...(hiddenText === "" ? {} : { hidden: hiddenText }) } }
    }
    const generationWalled = (reason: string): Readonly<{ completion: Response; generation: Generation }> => {
      log.warn("model.generation.wall", { cause: reason, wallMs: wall.totalMs, hidden, visible, completed: done.length, spentMs: spent(), ...streamFacts() })
      streamEnd(reason)
      const completion = { id, status: "incomplete", incomplete_details: { reason }, output: [...done, ...inFlight.values()] } as unknown as Response
      return { completion, generation: responsesGeneration(this.#identity, completion, dialect) }
    }
    // The clocks: whichever wall falls first names itself and aborts the request, headers and body alike.
    const clock = new AbortController()
    let fell: "reasoning" | "generation" | "idle" | undefined
    const fall = (which: "reasoning" | "generation" | "idle"): void => { if (fell === undefined) { fell = which; clock.abort() } }
    // The clocks run from the generation's admission, so the attempts of one generation share them: a stream that
    // broke at 84 s of a 120 s wall leaves its retry 36 s (path-tracing-reverse 2026-09-10: 84 s, a break, 124 s more).
    const left = (ms: number): number => Math.max(0, ms - (performance.now() - admitted))
    const timers: NodeJS.Timeout[] = []
    // A wall falls on a fact observed about the model, and the idle wall's fact is the wire's silence: every chunk of
    // the body re-arms it, the router's keep-alive comments too, which the SDK's parser drops before any event is seen.
    // Fed by substantive events alone it cut 4 of 4 long generations at 62.6 to 65.6 s, 257 s of a task, one of them
    // a generation that had just said it would write in parts (phone 2026-09-19T22:03Z to 22:15Z): OpenRouter's
    // minimax-m3 sends no event at all until a call's argument is whole, and a comment line every 0.42 s meanwhile
    // (probed 2026-09-20: no event for 25.2 s, no gap between bytes over 0.43 s).
    let idle: NodeJS.Timeout
    const alive = (): void => { clearTimeout(idle); idle = setTimeout(() => fall("idle"), this.#options.streamIdleMs ?? 60_000) }
    alive()
    const client = this.#client.withOptions({ fetch: async (input, init) => {
      const response = await fetch(input, init)
      if (response.body === null) return response
      return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { chunks += 1; alive(); controller.enqueue(chunk) } })), response)
    } })
    if (wall.ms !== undefined) timers.push(setTimeout(() => { if (!visible) fall("reasoning") }, left(wall.ms)))
    if (wall.totalMs !== undefined) timers.push(setTimeout(() => fall("generation"), left(wall.totalMs)))
    try {
      const active = signal === undefined ? clock.signal : AbortSignal.any([signal, clock.signal])
      const stream = await client.responses.create({ ...request, stream: true }, { signal: active, headers: { "Idempotency-Key": operation } })
      for await (const event of responseEvents(stream, this.#identity.model, active)) {
        events += 1
        lastEvent = event.type
        const at = performance.now()
        firstEventMs ??= at - began
        maxGapMs = Math.max(maxGapMs, at - lastEventAt)
        lastEventAt = at
        if (event.type === "response.output_text.delta" && event.delta.length > 0) {
          visibleChars += event.delta.length
          if (!visible) { visible = true; visibleMs = performance.now() - began }
          const item = inFlight.get(event.output_index)
          said += event.delta
          if (item !== undefined) {
            const content = (item["content"] ?? []) as Array<Record<string, unknown>>
            item["content"] = content
            const part = content[event.content_index] ?? { type: "output_text", text: "", annotations: [] }
            part["text"] = `${String(part["text"])}${event.delta}`
            content[event.content_index] = part
          }
        }
        if (event.type === "response.created") id = event.response.id
        else if (event.type === "response.reasoning_text.delta" || event.type === "response.reasoning_summary_text.delta") { hidden += event.delta.length; making(); if (hiddenText.length < HIDDEN_KEPT) hiddenText += event.delta.slice(0, HIDDEN_KEPT - hiddenText.length) }
        else if (event.type === "response.output_item.added") {
          items += 1
          if (event.item.type === "function_call") { inFlight.set(event.output_index, { ...event.item, arguments: "", status: "incomplete" }); forming.set(event.output_index, { tool: event.item.name, text: "" }); making() }
          if (event.item.type === "message") inFlight.set(event.output_index, { ...event.item, content: [], status: "incomplete" })
        }
        else if (event.type === "response.function_call_arguments.delta") {
          visibleChars += event.delta.length
          if (event.delta.length > 0 && !visible) { visible = true; visibleMs = performance.now() - began }
          const item = inFlight.get(event.output_index)
          if (item !== undefined) { item["arguments"] = `${String(item["arguments"])}${event.delta}`; const call = forming.get(event.output_index); if (call !== undefined) { call.text += event.delta; making() } }
        }
        else if (event.type === "response.output_item.done") { done.push(event.item); inFlight.delete(event.output_index); if (!visible && event.item.type !== "reasoning") { visible = true; visibleMs = performance.now() - began } }
        else if (event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") { final = event.response; streamEnd(event.type); break }
        if (!visible && wall.chars !== undefined && hidden > wall.chars) { stream.controller.abort(); return reasoningWalled() }
      }
    } catch (error) {
      // The SDK ends a stream quietly at an abort of its own; one it did not see arrives here.
      if (fell === undefined) {
        streamEnd("failed")
        throw error
      }
    } finally {
      for (const timer of timers) clearTimeout(timer)
      clearTimeout(idle!)
    }
    if (final !== undefined) return { completion: final, generation: withUsage(responsesGeneration(this.#identity, final, dialect), final, this.#identity.model) }
    if (fell === "reasoning") return reasoningWalled()
    if (fell === "generation" || fell === "idle") return generationWalled(fell === "idle" ? STREAM_IDLE : GENERATION_WALL)
    streamEnd("ended")
    throw new OpenAI.APIConnectionError({ message: `${this.#identity.model} stream ended before its final event` })
  }
}
