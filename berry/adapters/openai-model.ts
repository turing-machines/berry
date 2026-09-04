import OpenAI from "openai"
import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions"
import type { Logger } from "../infra/log.ts"
import type { ReasoningEffort } from "../model/catalog.ts"
import type { Context, Generation, Model } from "../processor/model.ts"
import { compatibleGeneration, compatibleMessages, compatibleTool } from "./openai-compatible.ts"

export type OpenAIModelOptions = Readonly<{
  key: string
  model: string
  endpoint?: string
  maxOutput: number
  temperature?: number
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
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0) throw new Error("maxAttempts must be a positive integer")
    this.#options = options
    this.#client = new OpenAI({
      apiKey: options.key,
      ...(options.endpoint === undefined ? {} : { baseURL: options.endpoint }),
      maxRetries: options.maxAttempts - 1,
      timeout: options.timeoutMs,
      fetch: options.fetch,
      logLevel: "error",
    })
  }

  async generate(context: Context, signal?: AbortSignal): Promise<Generation> {
    const options = this.#options
    const request: ChatCompletionCreateParamsNonStreaming = {
      model: options.model,
      messages: compatibleMessages(context),
      tools: context.tools.map((tool) => compatibleTool(tool)),
      max_completion_tokens: options.maxOutput,
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.reasoningEffort === undefined ? {} : { reasoning_effort: options.reasoningEffort }),
    }
    const started = Date.now()
    const completion = await this.#client.chat.completions.create(request, signal === undefined ? undefined : { signal })
    const generation = compatibleGeneration(options.model, completion)
    options.log?.info("generate", { model: options.model, ms: Date.now() - started, finishReason: generation.finishReason })
    return generation
  }
}
