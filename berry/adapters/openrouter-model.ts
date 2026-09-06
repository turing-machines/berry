import { dataUrl } from "../utils/media.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { encodeBase64 } from "../utils/base64.ts"
import { setTimeout as delay } from "node:timers/promises"
import OpenAI from "openai"
import type { ChatCompletion, ChatCompletionContentPart, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions"
import type { Logger } from "../utils/log.ts"
import type { ReasoningEffort } from "../model/catalog.ts"
import type { Context, Generation, MessagePart, Model } from "../processor/model.ts"
import { assertRequestBytes, compatibleGeneration, compatibleMessages, compatibleTool, openAIDataPart, parseDataUrl } from "./openai-compatible.ts"
import { observeGeneration } from "./model-diagnostics.ts"

export type OpenRouterModelOptions = Readonly<{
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

type OpenRouterRequest = ChatCompletionCreateParamsNonStreaming & Readonly<{
  reasoning?: Readonly<{ effort: ReasoningEffort }>
  provider?: Readonly<{ order: readonly string[]; allow_fallbacks: false }>
}>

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

const audioFormat = (mediaType: string): string => ({
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
}[mediaType] ?? mediaType.split("/")[1] ?? "")

const openRouterDataPart = (part: Extract<MessagePart, { kind: "data" }>): ChatCompletionContentPart => {
  if (part.mediaType.startsWith("audio/")) return { type: "input_audio", input_audio: { data: encodeBase64(part.data), format: audioFormat(part.mediaType) } } as ChatCompletionContentPart
  if (part.mediaType.startsWith("video/")) return { type: "video_url", video_url: { url: dataUrl(part) } } as unknown as ChatCompletionContentPart
  return openAIDataPart(part)
}

const openRouterGeneration = (model: string, completion: ChatCompletion): Generation => {
  const generation = compatibleGeneration(model, completion)
  const message = completion.choices[0]?.message as (ChatCompletion["choices"][number]["message"] & Readonly<{ images?: readonly Readonly<{ image_url?: Readonly<{ url?: unknown }> }>[] }>) | undefined
  const images = (message?.images ?? []).map((image) => parseDataUrl(image.image_url?.url, model))
  return images.length === 0 ? generation : Object.freeze({ ...generation, items: Object.freeze([...generation.items, ...images]) })
}

const unavailableUpstream = (error: unknown): boolean => error instanceof Error
  && "status" in error
  && error.status === 404
  && /no endpoints found/i.test(error.message)

export class OpenRouterModel implements Model {
  readonly #options: OpenRouterModelOptions
  readonly #client: OpenAI

  constructor(options: OpenRouterModelOptions) {
    if (!Number.isSafeInteger(options.maxOutput) || options.maxOutput <= 0) throw new Error("maxOutput must be a positive integer")
    if (!Number.isSafeInteger(options.maxRequestBytes) || options.maxRequestBytes <= 0) throw new Error("maxRequestBytes must be a positive integer")
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0) throw new Error("maxAttempts must be a positive integer")
    this.#options = options
    this.#client = new OpenAI({
      apiKey: options.key,
      baseURL: options.endpoint ?? "https://openrouter.ai/api/v1",
      maxRetries: options.maxAttempts - 1,
      timeout: options.timeoutMs,
      fetch: options.fetch,
      logLevel: "off",
    })
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const options = this.#options
    return observeGeneration({ ...options, provider: "openrouter", context, ...(signal === undefined ? {} : { signal }) }, async (fetch, log) => {
      const request: OpenRouterRequest = {
        model: options.model,
        messages: compatibleMessages(context, { dataPart: openRouterDataPart, replayAssistantData: true }),
        tools: context.tools.map((tool) => compatibleTool(tool, explicitSchema(tool.parameters) as Readonly<Record<string, Json>>)),
        max_tokens: options.maxOutput,
        ...(options.reasoningEffort === undefined ? {} : { reasoning: { effort: options.reasoningEffort } }),
        ...(options.upstream === undefined ? {} : { provider: { order: options.upstream, allow_fallbacks: false } }),
      }
      assertRequestBytes(request, options.maxRequestBytes)
      const client = this.#client.withOptions({ fetch })
      for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
        let completion: ChatCompletion
        try {
          completion = await client.chat.completions.create(request, signal === undefined ? undefined : { signal })
        } catch (error) {
          if (signal?.aborted === true || !unavailableUpstream(error) || attempt === options.maxAttempts) throw error
          log.warn("model.route.retry", { attempt, maxAttempts: options.maxAttempts, waitMs: 500 * 2 ** (attempt - 1) })
          await delay(500 * 2 ** (attempt - 1), undefined, signal === undefined ? undefined : { signal })
          continue
        }
        const error = (completion as ChatCompletion & Readonly<{ error?: unknown }>).error
        if (error === undefined) return { completion, generation: openRouterGeneration(options.model, completion) }
        if (attempt === options.maxAttempts) throw new Error(`${options.model} wire error: ${JSON.stringify(error).slice(0, 300)}`)
        log.warn("model.embedded.retry", { attempt, maxAttempts: options.maxAttempts })
      }
      throw new Error("unreachable model attempt boundary")
    })
  }
}
