import OpenAI from "openai"
import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions"
import type { Logger } from "../utils/log.ts"
import type { ReasoningEffort } from "../model/catalog.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import { assertRequestBytes, compatibleGeneration, compatibleMessages, compatibleTool } from "./openai-compatible.ts"
import { observeGeneration } from "./model-diagnostics.ts"

export type OpenAIModelOptions = Readonly<{
  key: string
  model: string
  endpoint?: string
  maxOutput: number
  maxRequestBytes: number
  reasoningEffort?: ReasoningEffort
  maxAttempts: number
  timeoutMs: number
  fetch: typeof globalThis.fetch
  log?: Logger
}>

export class OpenAIModel implements Model {
  readonly #options: OpenAIModelOptions
  readonly #client: OpenAI

  constructor(options: OpenAIModelOptions) {
    if (!Number.isSafeInteger(options.maxOutput) || options.maxOutput <= 0) throw new Error("maxOutput must be a positive integer")
    if (!Number.isSafeInteger(options.maxRequestBytes) || options.maxRequestBytes <= 0) throw new Error("maxRequestBytes must be a positive integer")
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0) throw new Error("maxAttempts must be a positive integer")
    this.#options = options
    this.#client = new OpenAI({
      apiKey: options.key,
      ...(options.endpoint === undefined ? {} : { baseURL: options.endpoint }),
      maxRetries: options.maxAttempts - 1,
      timeout: options.timeoutMs,
      fetch: options.fetch,
      logLevel: "off",
    })
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const options = this.#options
    return observeGeneration({ ...options, provider: "openai", context, ...(signal === undefined ? {} : { signal }) }, async (fetch) => {
      const request: ChatCompletionCreateParamsNonStreaming = {
        model: options.model,
        messages: compatibleMessages(context),
        tools: context.tools.map((tool) => compatibleTool(tool)),
        max_completion_tokens: options.maxOutput,
        ...(options.reasoningEffort === undefined ? {} : { reasoning_effort: options.reasoningEffort }),
      }
      assertRequestBytes(request, options.maxRequestBytes)
      const completion = await this.#client.withOptions({ fetch }).chat.completions.create(request, signal === undefined ? undefined : { signal })
      return { completion, generation: compatibleGeneration(options.model, completion) }
    })
  }
}
