import type { Logger } from "../infra/log.ts"
import type { ModelCatalog, ReasoningEffort } from "../model/catalog.ts"
import type { Model } from "../processor/model.ts"
import { OpenAIModel } from "./openai-model.ts"
import { OpenRouterModel } from "./openrouter-model.ts"

export type ModelFactoryOptions = Readonly<{
  catalog: ModelCatalog
  environment: Readonly<Record<string, string | undefined>>
  maxAttempts: number
  timeoutMs: number
  fetch: typeof globalThis.fetch
  log?: Logger
}>

/** Constructs a Model from one catalog row and explicit host configuration. */
export class ModelFactory {
  readonly #options: ModelFactoryOptions

  constructor(options: ModelFactoryOptions) {
    this.#options = options
  }

  create(name: string, overrides?: Readonly<{ reasoningEffort?: ReasoningEffort; maxOutput?: number }>): Model {
    const entry = this.#options.catalog.entry(name)
    const key = this.#options.environment[entry.provider.authEnv]
    if (key === undefined || key === "") throw new Error(`model ${name}: set ${entry.provider.authEnv}`)
    const reasoningEffort = overrides?.reasoningEffort ?? entry.reasoningEffort
    const options = {
      key,
      model: entry.wire,
      ...(entry.provider.baseUrl === undefined ? {} : { endpoint: entry.provider.baseUrl }),
      maxOutput: overrides?.maxOutput ?? entry.maxOutput,
      ...(entry.temperature === undefined ? {} : { temperature: entry.temperature }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(entry.upstream === undefined ? {} : { upstream: entry.upstream }),
      maxAttempts: this.#options.maxAttempts,
      timeoutMs: this.#options.timeoutMs,
      fetch: this.#options.fetch,
      ...(this.#options.log === undefined ? {} : { log: this.#options.log }),
    }
    return entry.provider.protocol === "openrouter" ? new OpenRouterModel(options) : new OpenAIModel(options)
  }
}
