import type { Logger } from "../utils/log.ts"
import type { ModelCatalog } from "../model/catalog.ts"
import type { Model } from "../processor/model.ts"
import { OpenAIModel } from "./openai-model.ts"
import { OpenRouterModel } from "./openrouter-model.ts"
import { ModelScheduler } from "./model-scheduler.ts"

export type ModelFactoryOptions = Readonly<{
  catalog: ModelCatalog
  environment: Readonly<Record<string, string | undefined>>
  maxAttempts: number
  maxRequestBytes: number
  timeoutMs: number
  maxConcurrency?: number
  fetch: typeof globalThis.fetch
  log?: Logger
}>

/** Constructs a Model from one catalog row and explicit host configuration. */
export class ModelFactory {
  readonly #options: ModelFactoryOptions
  readonly #scheduler: ModelScheduler | undefined

  constructor(options: ModelFactoryOptions) {
    this.#options = options
    this.#scheduler = options.maxConcurrency === undefined ? undefined : new ModelScheduler(options.maxConcurrency, options.log)
  }

  create(name: string, overrides?: Readonly<{ maxOutput?: number }>): Model {
    const entry = this.#options.catalog.entry(name)
    const key = this.#options.environment[entry.provider.authEnv]
    if (key === undefined || key === "") throw new Error(`model ${name}: set ${entry.provider.authEnv}`)
    const options = {
      key,
      model: entry.wire,
      ...(entry.provider.baseUrl === undefined ? {} : { endpoint: entry.provider.baseUrl }),
      maxOutput: overrides?.maxOutput ?? entry.maxOutput,
      ...(entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort }),
      ...(entry.upstream === undefined ? {} : { upstream: entry.upstream }),
      maxAttempts: this.#options.maxAttempts,
      maxRequestBytes: this.#options.maxRequestBytes,
      timeoutMs: this.#options.timeoutMs,
      fetch: this.#options.fetch,
      ...(this.#options.log === undefined ? {} : { log: this.#options.log }),
    }
    const model = entry.provider.protocol === "openrouter" ? new OpenRouterModel(options) : new OpenAIModel(options)
    const scheduler = this.#scheduler
    return scheduler === undefined ? model : { generate: (context, signal) => scheduler.generate(model, context, signal) }
  }
}
