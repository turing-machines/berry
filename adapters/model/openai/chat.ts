import OpenAI from "openai"
import type { Model, ModelCard, ModelConfig, ModelContext, ModelEntry, ModelEvent } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type { ProviderSheet } from "../catalog.ts"
import { DeltaFold, runChat } from "../openai-wire.ts"

/**
 * The OpenAI adapter: the chat dialect spoken to api.openai.com. This
 * module hides only transport — authentication and the streaming
 * request. One first-party provider needs no absorbers, and none may
 * accumulate here: a model-zoo quirk belongs to the adapter whose zoo
 * produced it (§17.1), never to this one. The zoo's FACTS are not
 * code either: the catalog sheet (§10.22, catalog/openai.yaml)
 * answers every card and curates the picker — no provider without a
 * live catalog holds a hand table in source.
 */
export type OpenAiConfig = Readonly<{
  apiKey: string
  /** Transport override; absent, api.openai.com speaks. */
  baseURL?: string
  /** §10.22: the provider's catalog sheet — the declarative card
   * knowledge; absent, every model degrades whole (cardless). */
  sheet?: ProviderSheet
  /** §18.3: the `model.openai` channel; unwired says nothing. */
  log?: Log
}>

export class OpenAiChat implements Model {
  private readonly client: OpenAI
  private readonly sheet: ProviderSheet | undefined
  private readonly log: Log

  constructor(config: OpenAiConfig) {
    this.client = new OpenAI(config.baseURL === undefined ? { apiKey: config.apiKey } : { apiKey: config.apiKey, baseURL: config.baseURL })
    this.sheet = config.sheet
    this.log = config.log ?? SILENT
  }

  async card(ref: Readonly<{ provider: string; model: string }>): Promise<ModelCard | undefined> {
    return this.sheet?.card(ref.model)
  }

  async list(): Promise<readonly ModelEntry[]> {
    return (this.sheet?.curated ?? []).map((model) => {
      const card = this.sheet?.card(model)
      return { ref: { provider: "openai", model }, ...(card === undefined ? {} : { card }) }
    })
  }

  generate(config: ModelConfig, context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent> {
    return runChat(this.client, config, context, signal, this.log, new DeltaFold()) // the clean stream opens verbatim
  }
}
