import OpenAI from "openai"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type { WireChunk } from "../openai-wire.ts"
import { DeltaFold, foldStream, wireRequest } from "../openai-wire.ts"

/**
 * The OpenAI adapter: the chat dialect spoken to api.openai.com. This
 * module hides only transport — authentication and the streaming
 * request. One first-party provider needs no absorbers, and none may
 * accumulate here: a model-zoo quirk belongs to the adapter whose zoo
 * produced it (§17.1), never to this one.
 */
export type OpenAiConfig = Readonly<{
  apiKey: string
  /** Transport override; absent, api.openai.com speaks. */
  baseURL?: string
  /** §18.3: the `model.openai` channel; unwired says nothing. */
  log?: Log
}>

export class OpenAiChat implements Model {
  private readonly client: OpenAI
  private readonly log: Log

  constructor(config: OpenAiConfig) {
    this.client = new OpenAI(config.baseURL === undefined ? { apiKey: config.apiKey } : { apiKey: config.apiKey, baseURL: config.baseURL })
    this.log = config.log ?? SILENT
  }

  generate(config: ModelConfig, context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const client = this.client
    const log = this.log
    return (async function* () {
      const { body, messages, tools } = wireRequest(config, context)
      log.info("request", () => ({
        model: config.model.model,
        messages: messages.length,
        chars: messages.reduce((n, m) => n + m.content.length, 0),
        tools: tools.length,
      }))
      const stream = await client.chat.completions.create(body as never, { signal })
      log.debug("stream open", { model: config.model.model })
      yield* foldStream(stream as unknown as AsyncIterable<WireChunk>, new DeltaFold(), log) // the clean stream opens verbatim
    })()
  }
}
