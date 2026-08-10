import OpenAI from "openai"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type { LeadTransform, WireChunk } from "../openai-wire.ts"
import { DeltaFold, foldStream, wireRequest } from "../openai-wire.ts"

/**
 * The OpenRouter adapter: the OpenAI chat dialect spoken through
 * openrouter.ai. This module hides everything the model zoo behind one
 * endpoint does to a clean stream — many models, uneven providers —
 * so no absorber ever leaks into the OpenAI adapter. Its quirk set
 * today (§10.17): the content channel's opening drops stray newlines
 * and scrubs one leaked reasoning marker. New zoo behavior lands here
 * and only here (§17.1: quirks stop at their adapter).
 */

/** §10.17: the reasoning-marker CLASS, not an enumeration — vendors
 * namespace their think tags (`<think>`, `</think>`, `</mm:think>`,
 * `<thinking>`, …), and a listed pair let the next vendor's residue
 * through as content on a live tape. */
const MARKER = /^<\/?[^<>\s]{0,24}think(?:ing)?>/
const MARKER_BUILDING = /^<[^<>]{0,30}$/

/** The zoo's opening absorber: leading newlines drop, one stray marker
 * scrubs, a possible marker still building holds; anything else opens
 * verbatim. Exactly two transforms — nothing later is ever touched. */
export const openRouterLead: LeadTransform = (lead) => {
  const stripped = lead.replace(/^\n+/, "")
  if (MARKER.test(stripped)) return stripped.replace(MARKER, "").replace(/^\n+/, "")
  if (MARKER_BUILDING.test(stripped)) return undefined
  return stripped
}

export type OpenRouterConfig = Readonly<{
  apiKey: string
  /** Transport override; absent, openrouter.ai speaks. */
  baseURL?: string
  /** §18.3: the `model.openrouter` channel; unwired says nothing. */
  log?: Log
}>

export class OpenRouterChat implements Model {
  private readonly client: OpenAI
  private readonly log: Log

  constructor(config: OpenRouterConfig) {
    this.client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL ?? "https://openrouter.ai/api/v1" })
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
      yield* foldStream(stream as unknown as AsyncIterable<WireChunk>, new DeltaFold(openRouterLead), log)
    })()
  }
}
