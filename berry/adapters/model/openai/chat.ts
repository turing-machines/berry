import OpenAI from "openai"
import { isJsonObject } from "../../../core/json.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type { WireChunk } from "../openai-wire.ts"
import { DeltaFold, wireMessages, wireTools } from "../openai-wire.ts"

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
      const tools = wireTools(context)
      const params = isJsonObject(config.params) ? config.params : {}
      const messages = wireMessages(context)
      log.info("request", () => ({
        model: config.model.model,
        messages: messages.length,
        chars: messages.reduce((n, m) => n + m.content.length, 0),
        tools: tools.length,
      }))
      const stream = await client.chat.completions.create(
        {
          model: config.model.model,
          messages: messages as never,
          ...(tools.length > 0 ? { tools: tools as never } : {}),
          stream: true,
          ...(params as object),
        },
        { signal },
      )
      log.debug("stream open", { model: config.model.model })
      const fold = new DeltaFold() // the clean stream opens verbatim
      for await (const chunk of stream) {
        const events = fold.chunk(chunk as WireChunk)
        if (log.enabled("trace")) log.trace("delta", { kinds: events.map((e) => e.kind) })
        yield* events
      }
      const tail = fold.end()
      log.debug("stream end", fold.shape()) // an empty pass names its shape
      yield* tail
    })()
  }
}
