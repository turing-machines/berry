import type { Memory } from "../memory/memory.ts"
import type { Model, Listener } from "../model/model.ts"
import type { ModelCatalog, ReasoningEffort } from "../model/catalog.ts"
import type { Logger } from "../infra/log.ts"
import { ChatModel } from "./chat-model.ts"

export type ModelAssemblerOptions = Readonly<{
  catalog: ModelCatalog
  environment: Readonly<Record<string, string | undefined>>
  listener?: Listener
  memory?: Memory
  maxAttempts: number
  attemptTimeoutMs: number
  idleTimeoutMs: number
  retryDelayMs: number
  log?: Logger
}>

/** A catalog entry becomes one configured model object. */
export class ModelAssembler {
  readonly #options: ModelAssemblerOptions

  constructor(options: ModelAssemblerOptions) {
    this.#options = options
  }

  model(name: string, overrides?: Readonly<{ reasoningEffort?: ReasoningEffort }>): Model {
    const entry = this.#options.catalog.entry(name)
    const key = this.#options.environment[entry.provider.authEnv]
    if (key === undefined || key === "") throw new Error(`model ${name}: set ${entry.provider.authEnv}`)
    const reasoningEffort = overrides?.reasoningEffort ?? entry.reasoningEffort
    return new ChatModel({
      protocol: entry.provider.protocol,
      key,
      wire: entry.wire,
      ...(entry.provider.baseUrl === undefined ? {} : { baseUrl: entry.provider.baseUrl }),
      ...(this.#options.listener === undefined ? {} : { listener: this.#options.listener }),
      maxOutput: entry.maxOutput,
      ...(entry.temperature === undefined ? {} : { temperature: entry.temperature }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(entry.upstream === undefined ? {} : { upstream: entry.upstream }),
      inputModalities: entry.inputModalities,
      maxAttempts: this.#options.maxAttempts,
      attemptTimeoutMs: this.#options.attemptTimeoutMs,
      idleTimeoutMs: this.#options.idleTimeoutMs,
      retryDelayMs: this.#options.retryDelayMs,
      ...(this.#options.memory === undefined ? {} : { memory: this.#options.memory }),
      ...(this.#options.log === undefined ? {} : { log: this.#options.log }),
    })
  }
}
