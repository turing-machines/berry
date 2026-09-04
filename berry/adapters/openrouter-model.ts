import OpenAI from "openai"
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions"
import type { Logger } from "../infra/log.ts"
import type { ReasoningEffort } from "../model/catalog.ts"
import { isJsonObject, type Json } from "../processor/json.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import { compatibleGeneration, compatibleMessages, compatibleTool } from "./openai-compatible.ts"

export type OpenRouterModelOptions = Readonly<{
  key: string
  model: string
  endpoint?: string
  maxOutput: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
  upstream?: readonly string[]
  maxAttempts: number
  timeoutMs: number
  fetch: typeof globalThis.fetch
  log?: Logger
}>

type OpenRouterRequest = ChatCompletionCreateParamsNonStreaming & Readonly<{
  reasoning?: Readonly<{ effort: ReasoningEffort }>
  provider?: Readonly<{ order: readonly string[]; allow_fallbacks: false }>
}>

type OpenRouterError = Readonly<{ error?: unknown }>

const TYPES = ["null", "boolean", "number", "string", "array", "object"] as const

const valueType = (value: Json): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value

const schemaTypes = (schema: Json): readonly string[] => {
  if (!isJsonObject(schema)) return TYPES
  if (typeof schema["type"] === "string") return [schema["type"]]
  if (Array.isArray(schema["type"])) return schema["type"].filter((value): value is string => typeof value === "string")
  return TYPES
}

/** OpenRouter upstreams may reject schema nodes whose type is implicit. */
const explicitSchema = (schema: Json): Json => {
  if (Array.isArray(schema)) return schema.map(explicitSchema)
  if (!isJsonObject(schema)) return schema
  const out: { [key: string]: Json } = { ...schema }
  if (isJsonObject(out["properties"])) out["properties"] = Object.fromEntries(Object.entries(out["properties"]).map(([name, value]) => [name, explicitSchema(value)]))
  if (out["items"] !== undefined) out["items"] = explicitSchema(out["items"])
  if (Array.isArray(out["anyOf"])) out["anyOf"] = out["anyOf"].map(explicitSchema)
  if (Array.isArray(out["oneOf"])) out["oneOf"] = out["oneOf"].map(explicitSchema)
  if (Array.isArray(out["allOf"])) out["allOf"] = out["allOf"].map(explicitSchema)
  if (isJsonObject(out["additionalProperties"])) out["additionalProperties"] = explicitSchema(out["additionalProperties"])
  if (out["type"] !== undefined) return out
  let types: readonly string[]
  if (out["const"] !== undefined) types = [valueType(out["const"])]
  else if (Array.isArray(out["enum"])) types = out["enum"].map(valueType)
  else if (Array.isArray(out["anyOf"])) types = out["anyOf"].flatMap(schemaTypes)
  else if (out["properties"] !== undefined || out["additionalProperties"] !== undefined) types = ["object"]
  else if (out["items"] !== undefined) types = ["array"]
  else types = TYPES
  const unique = [...new Set(types)]
  out["type"] = unique.length === 1 ? unique[0] as string : unique
  return out
}

const embeddedError = (completion: ChatCompletion): unknown => (completion as OpenRouterError).error

export class OpenRouterModel implements Model {
  readonly #options: OpenRouterModelOptions
  readonly #client: OpenAI

  constructor(options: OpenRouterModelOptions) {
    if (!Number.isSafeInteger(options.maxOutput) || options.maxOutput <= 0) throw new Error("maxOutput must be a positive integer")
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0) throw new Error("maxAttempts must be a positive integer")
    this.#options = options
    this.#client = new OpenAI({
      apiKey: options.key,
      baseURL: options.endpoint ?? "https://openrouter.ai/api/v1",
      maxRetries: options.maxAttempts - 1,
      timeout: options.timeoutMs,
      fetch: options.fetch,
      logLevel: "error",
    })
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const options = this.#options
    const messages = compatibleMessages(context)
    const request: OpenRouterRequest = {
      model: options.model,
      messages: messages.length === 1 ? [...messages, { role: "user", content: "[]" }] : messages,
      tools: context.tools.map((tool) => compatibleTool(tool, explicitSchema(tool.parameters) as Readonly<Record<string, Json>>)),
      max_tokens: options.maxOutput,
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.reasoningEffort === undefined ? {} : { reasoning: { effort: options.reasoningEffort } }),
      ...(options.upstream === undefined ? {} : { provider: { order: options.upstream, allow_fallbacks: false } }),
    }
    for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
      const started = Date.now()
      const completion = await this.#client.chat.completions.create(request, signal === undefined ? undefined : { signal })
      const error = embeddedError(completion)
      if (error === undefined) {
        const generation = compatibleGeneration(options.model, completion)
        options.log?.info("generate", { model: options.model, attempt, ms: Date.now() - started, finishReason: generation.finishReason })
        return generation
      }
      if (attempt === options.maxAttempts) throw new Error(`${options.model} wire error: ${JSON.stringify(error).slice(0, 300)}`)
      options.log?.warn("retry embedded error", { model: options.model, attempt, reason: error })
    }
    throw new Error("unreachable model attempt boundary")
  }
}
