import OpenAI from "openai"
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses"
import type { Context, ModalityDefinition, MessagePart, ToolDefinition } from "../../../model.ts"
import { isJsonObject, type Json } from "../../../utils/json.ts"
import { dataUrl, extension } from "../../../utils/media.ts"
import { encodeBase64 } from "../../../utils/base64.ts"
import { ResponsesModel, type ResponsesModelOptions } from "../responses/responses-model.ts"
import { ResponsesDialect } from "../responses/responses-dialect.ts"
import { ResponsesMedia, type ResponsesMediaOptions } from "../responses/responses-media.ts"
import { ResponsesError } from "../responses/responses-codec.ts"
import { MiniMaxResponsesDialect } from "../minimax/minimax-responses.ts"
import { MiMoResponsesDialect } from "../xiaomi/mimo-responses.ts"
import { statusReason, type RetryFailure } from "../retry.ts"

const TYPES = ["null", "boolean", "number", "string", "array", "object"] as const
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

class OpenRouterMedia extends ResponsesMedia {
  constructor(options: ResponsesMediaOptions) {
    super(options, { input: ["text", "image", "audio", "video", "file"], output: ["text", "image"] })
  }
  protected override data(part: Extract<MessagePart, { kind: "data" }>): Json | undefined {
    if (this.modalities.accepts("input", part.mediaType)) {
      if (part.mediaType.startsWith("audio/")) return { type: "input_audio", input_audio: { data: encodeBase64(part.data), format: extension(part.mediaType) } }
      if (part.mediaType.startsWith("video/")) return { type: "input_video", video_url: dataUrl(part) }
    }
    // A PDF always reaches the router: native where supported, free text extraction otherwise.
    if (part.mediaType === "application/pdf") return { type: "input_file", file_data: dataUrl(part), filename: `${part.address}.pdf` }
    return super.data(part)
  }
}

/** OpenRouter owns routing and wire extensions; the shared Responses transport owns streaming and retries.
 * https://openrouter.ai/docs/guides/routing/provider-selection */
export class OpenRouterDialect extends ResponsesDialect {
  readonly #upstream: readonly string[] | undefined
  readonly #model: ResponsesDialect
  constructor(upstream?: readonly string[], model: ResponsesDialect = new ResponsesDialect()) {
    super()
    this.#upstream = upstream
    this.#model = model
  }
  override bind(tools: readonly ToolDefinition[]): ResponsesDialect { return new OpenRouterDialect(this.#upstream, this.#model.bind(tools)) }
  override media(options: ResponsesMediaOptions): ResponsesMedia { return new OpenRouterMedia(options) }
  override parameters(tool: ToolDefinition): Readonly<Record<string, Json>> { return explicitSchema(this.#model.parameters(tool)) as Readonly<Record<string, Json>> }
  override decode(tool: string, value: Json): Json { return this.#model.decode(tool, value) }
  override encode(tool: string, value: Json): Json { return this.#model.encode(tool, value) }
  override text(output: readonly Json[]): ReadonlyMap<Json, string> { return this.#model.text(output) }
  override request(request: ResponseCreateParamsNonStreaming, context: Context, modalities: ModalityDefinition): ResponseCreateParamsNonStreaming {
    return Object.assign({}, request, {
      modalities: modalities.output,
      // Order is a preference, never an allowlist. Supporting every parameter is mandatory on every route.
      provider: { ...(this.#upstream === undefined ? {} : { order: this.#upstream }), allow_fallbacks: true, require_parameters: true },
      ...(context.messages.some(message => message.content.some(part => part.kind === "data" && part.mediaType === "application/pdf"))
        ? { plugins: [{ id: "file-parser", pdf: { engine: modalities.input.includes("file") ? "native" : "pdf-text" } }] } : {}),
    })
  }
  override failure(error: unknown): RetryFailure | undefined {
    if (error instanceof OpenAI.APIError && error.status === 404 && /no endpoints found/i.test(error.message)) return { reason: "route", headers: error.headers }
    // Router error frames may carry HTTP-like numeric codes even after HTTP 200.
    if (error instanceof ResponsesError && /^\d{3}$/.test(error.code)) {
      const reason = statusReason(Number(error.code))
      if (reason !== undefined) return { reason }
    }
    return undefined
  }
}

export type OpenRouterModelOptions = Omit<ResponsesModelOptions, "provider" | "dialect"> & Readonly<{ upstream?: readonly string[] }>

export class OpenRouterModel extends ResponsesModel {
  constructor(options: OpenRouterModelOptions) {
    const { upstream, ...shared } = options
    const model = options.model.startsWith("minimax/") ? new MiniMaxResponsesDialect()
      : options.model.startsWith("xiaomi/") ? new MiMoResponsesDialect() : new ResponsesDialect()
    super({ ...shared, provider: "openrouter", endpoint: options.endpoint ?? "https://openrouter.ai/api/v1", dialect: new OpenRouterDialect(upstream, model) })
  }
}
