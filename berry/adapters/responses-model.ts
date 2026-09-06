import OpenAI from "openai"
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses"
import { setTimeout as delay } from "node:timers/promises"
import { isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import type { ReasoningEffort } from "../model/catalog.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import { assertRequestBytes, responsesGeneration, responsesInput, responsesTool, type ResponsesIdentity } from "./responses-codec.ts"
import { observeGeneration } from "./model-diagnostics.ts"

export type ResponsesModelOptions = Readonly<{
  provider: ResponsesIdentity["provider"]
  key: string
  model: string
  endpoint?: string
  maxOutput: number
  maxRequestBytes: number
  reasoningEffort?: ReasoningEffort
  upstream?: readonly string[]
  maxAttempts: number
  timeoutMs: number
  fetch: typeof globalThis.fetch
  log?: Logger
}>

const TYPES = ["null", "boolean", "number", "string", "array", "object"] as const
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

export class ResponsesModel implements Model {
  readonly #options: ResponsesModelOptions
  readonly #identity: ResponsesIdentity
  readonly #client: OpenAI

  constructor(options: ResponsesModelOptions) {
    for (const key of ["maxOutput", "maxRequestBytes", "maxAttempts", "timeoutMs"] as const) if (!Number.isSafeInteger(options[key]) || options[key] <= 0) throw new Error(`${key} must be a positive integer`)
    this.#options = options
    this.#identity = { provider: options.provider, model: options.model, endpoint: options.endpoint ?? (options.provider === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1") }
    this.#client = new OpenAI({ apiKey: options.key, baseURL: this.#identity.endpoint, maxRetries: options.maxAttempts - 1, timeout: options.timeoutMs, fetch: options.fetch, logLevel: "off" })
  }

  generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const options = this.#options
    return observeGeneration({ ...options, context, ...(signal === undefined ? {} : { signal }) }, async (fetch, log) => {
      const request: ResponseCreateParamsNonStreaming & Readonly<{ provider?: Readonly<{ order: readonly string[]; allow_fallbacks: false }> }> = {
        model: options.model, instructions: context.system, input: responsesInput(context, this.#identity),
        tools: context.tools.map(tool => responsesTool(tool, options.provider === "openrouter" ? explicitSchema(tool.parameters) as Readonly<Record<string, Json>> : tool.parameters)),
        store: false, truncation: "disabled", include: ["reasoning.encrypted_content"], max_output_tokens: options.maxOutput,
        ...(options.reasoningEffort === undefined ? {} : { reasoning: { effort: options.reasoningEffort } }),
        ...(options.provider !== "openrouter" || options.upstream === undefined ? {} : { provider: { order: options.upstream, allow_fallbacks: false } }),
      }
      assertRequestBytes(request, options.maxRequestBytes)
      for (let attempt = 1; ; attempt++) {
        try {
          const completion = await this.#client.withOptions({ fetch }).responses.create(request, signal === undefined ? undefined : { signal })
          return { completion, generation: responsesGeneration(this.#identity, completion) }
        } catch (error) {
          if (options.provider !== "openrouter" || signal?.aborted === true || attempt >= options.maxAttempts || !(error instanceof OpenAI.APIError) || error.status !== 404 || !/no endpoints found/i.test(error.message)) throw error
          const waitMs = 500 * 2 ** (attempt - 1)
          log.warn("model.route.retry", { attempt, maxAttempts: options.maxAttempts, waitMs })
          await delay(waitMs, undefined, signal === undefined ? undefined : { signal })
        }
      }
    })
  }
}
