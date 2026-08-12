import OpenAI from "openai"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type { WireChunk } from "../openai-wire.ts"
import { DeltaFold, foldStream, providerFault, wireRequest } from "../openai-wire.ts"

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

/** §10.5: the adapter's own knowledge of its zoo — what each model
 * family reads as input, already narrowed to what the chat dialect can
 * carry (image, audio, PDF). First match wins, so the audio families
 * stand before the vision ones; an unknown model is text-only, a
 * visible degradation the compact descriptor states. */
const ZOO: readonly (readonly [RegExp, readonly string[]])[] = [
  [/-audio/, ["audio/*"]],
  [/^(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|chatgpt-4o|o1(-|$)|o3(-|$)|o4(-|$))/, ["image/*", "application/pdf"]],
]

/** §9.5: the zoo's context lengths in tokens — the provider's own
 * stated totals per family; an unmatched model declares nothing and
 * the composition ceiling stands alone. */
const CONTEXT_ZOO: readonly (readonly [RegExp, number])[] = [
  [/^gpt-4\.1/, 1_047_576],
  [/^gpt-5/, 400_000],
  [/^(o1(-|$)|o3(-|$)|o4(-|$))/, 200_000],
  [/^(gpt-4o|chatgpt-4o|gpt-4-turbo)/, 128_000],
]

export class OpenAiChat implements Model {
  private readonly client: OpenAI
  private readonly log: Log

  constructor(config: OpenAiConfig) {
    this.client = new OpenAI(config.baseURL === undefined ? { apiKey: config.apiKey } : { apiKey: config.apiKey, baseURL: config.baseURL })
    this.log = config.log ?? SILENT
  }

  async modalities(ref: Readonly<{ provider: string; model: string }>): Promise<readonly string[]> {
    const id = ref.model.toLowerCase()
    for (const [family, modalities] of ZOO) {
      if (family.test(id)) return modalities
    }
    return []
  }

  async contextWindow(ref: Readonly<{ provider: string; model: string }>): Promise<number | undefined> {
    const id = ref.model.toLowerCase()
    for (const [family, tokens] of CONTEXT_ZOO) {
      if (family.test(id)) return tokens
    }
    return undefined
  }

  generate(config: ModelConfig, context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const client = this.client
    const log = this.log
    return (async function* () {
      const { body, messages, tools } = wireRequest(config, context)
      log.info("request", () => ({
        model: config.model.model,
        messages: messages.length,
        chars: messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length), 0),
        tools: tools.length,
      }))
      try {
        const stream = await client.chat.completions.create(body as never, { signal })
        log.debug("stream open", { model: config.model.model })
        yield* foldStream(stream as unknown as AsyncIterable<WireChunk>, new DeltaFold(), log) // the clean stream opens verbatim
      } catch (error) {
        providerFault(error, signal) // §10.13: transient is the wire's, a 4xx refusal teaches
      }
    })()
  }
}
