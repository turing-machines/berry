import type { Logger, WireSink } from "../../utils/log.ts"
import type { ModelCatalog } from "./model-catalog.ts"
import type { Model, ReasoningEffort } from "../../model.ts"
import { ResponsesModel } from "./responses/responses-model.ts"
import { ModelScheduler } from "./model-scheduler.ts"
import { MiniMaxResponsesDialect } from "./minimax/minimax-responses.ts"

export type ModelFactoryOptions = Readonly<{
  catalog: ModelCatalog
  environment: Readonly<Record<string, string | undefined>>
  maxAttempts: number
  maxRequestBytes: number
  timeoutMs: number
  streamIdleMs?: number
  patienceMs?: number
  maxConcurrency?: number
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink | undefined
}>

/** Constructs a Model from one catalog row and explicit host configuration. */
export class ModelFactory {
  readonly #options: ModelFactoryOptions
  readonly #scheduler: ModelScheduler | undefined

  constructor(options: ModelFactoryOptions) {
    this.#options = options
    this.#scheduler = options.maxConcurrency === undefined ? undefined : new ModelScheduler(options.maxConcurrency, options.log)
  }

  create(name: string, overrides?: Readonly<{ maxOutput?: number; reasoningEffort?: ReasoningEffort; reasoningWall?: number }>): Model {
    const entry = this.#options.catalog.entry(name)
    const key = this.#options.environment[entry.provider.authEnv]
    if (key === undefined || key === "") throw new Error(`model ${name}: set ${entry.provider.authEnv}`)
    const options = {
      key,
      model: entry.wire,
      ...(entry.provider.baseUrl === undefined ? {} : { endpoint: entry.provider.baseUrl }),
      maxOutput: overrides?.maxOutput ?? entry.maxOutput,
      vision: entry.vision,
      pdf: entry.pdf,
      addressFormat: entry.addressFormat,
      ...((overrides?.reasoningEffort ?? entry.reasoningEffort) === undefined ? {} : { reasoningEffort: overrides?.reasoningEffort ?? entry.reasoningEffort }),
      ...(entry.reasoningFloor === undefined ? {} : { reasoningFloor: entry.reasoningFloor }),
      ...(overrides?.reasoningWall === undefined ? {} : { reasoningWall: overrides.reasoningWall }),
      ...(entry.upstream === undefined ? {} : { upstream: entry.upstream }),
      maxAttempts: this.#options.maxAttempts,
      maxRequestBytes: this.#options.maxRequestBytes,
      timeoutMs: this.#options.timeoutMs,
      ...(this.#options.streamIdleMs === undefined ? {} : { streamIdleMs: this.#options.streamIdleMs }),
      ...(this.#options.patienceMs === undefined ? {} : { patienceMs: this.#options.patienceMs }),
      fetch: this.#options.fetch,
      ...(this.#options.log === undefined ? {} : { log: this.#options.log }),
      ...(this.#options.wire === undefined ? {} : { wire: this.#options.wire }),
    }
    const model = new ResponsesModel({ ...options, provider: entry.provider.protocol,
      ...(entry.provider.protocol === "openrouter" && entry.wire.startsWith("minimax/") ? { dialect: new MiniMaxResponsesDialect() } : {}),
    })
    const scheduler = this.#scheduler
    return scheduler === undefined ? model : { generate: (context, signal, options) => scheduler.generate(model, context, signal, options) }
  }
}
