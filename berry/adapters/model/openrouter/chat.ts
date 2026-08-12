import OpenAI from "openai"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type { LeadTransform, WireChunk } from "../openai-wire.ts"
import { DeltaFold, foldStream, providerFault, wireRequest } from "../openai-wire.ts"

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
  // An all-newline lead keeps holding: opening the channel on "" would
  // let a marker in the NEXT chunk through verbatim — the live leak.
  if (stripped.length === 0) return undefined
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

/** One catalog row: the model's modalities (§10.5) and its stated
 * context length in tokens (§9.5) — one fetch feeds both answers. */
type CatalogEntry = Readonly<{ modalities: readonly string[]; context?: number }>

/** §10.5: the catalog's modality names, narrowed to what this chat
 * dialect can carry end-to-end — the zoo also lists "video", but the
 * wire has no shape for it, so a video-capable model still reads
 * text-only here and the descriptor stays compact. */
const CATALOG_MODALITIES: Readonly<{ [name: string]: string }> = {
  image: "image/*",
  audio: "audio/*",
  file: "application/pdf",
}

export class OpenRouterChat implements Model {
  private readonly client: OpenAI
  private readonly log: Log
  private readonly baseURL: string
  private catalog: Promise<ReadonlyMap<string, CatalogEntry>> | undefined

  constructor(config: OpenRouterConfig) {
    this.baseURL = config.baseURL ?? "https://openrouter.ai/api/v1"
    this.client = new OpenAI({ apiKey: config.apiKey, baseURL: this.baseURL })
    this.log = config.log ?? SILENT
  }

  /** §9.5: the same catalog states each model's context length — the
   * zoo's own number, so the window wall follows `model/config` by
   * construction; an unlisted model declares nothing. */
  async contextWindow(ref: Readonly<{ provider: string; model: string }>): Promise<number | undefined> {
    this.catalog ??= this.fetchCatalog()
    return (await this.catalog).get(ref.model)?.context
  }

  /** §10.5: the zoo states its own modalities — the provider catalog's
   * `input_modalities` for the selected model, fetched once and cached
   * for the adapter's lifetime; an unreachable catalog degrades to
   * text-only, is logged, and re-asks on the next pass. */
  async modalities(ref: Readonly<{ provider: string; model: string }>): Promise<readonly string[]> {
    this.catalog ??= this.fetchCatalog()
    return (await this.catalog).get(ref.model)?.modalities ?? []
  }

  private async fetchCatalog(): Promise<ReadonlyMap<string, CatalogEntry>> {
    try {
      // Awaited inside Step compose: a blackholed catalog must fail
      // fast into the text-only degrade, never stall the pass.
      const response = await fetch(`${this.baseURL}/models`, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error(`/models -> ${response.status}`)
      const body = (await response.json()) as Readonly<{
        data?: readonly Readonly<{ id?: string; context_length?: number; architecture?: Readonly<{ input_modalities?: readonly string[] }> }>[]
      }>
      const map = new Map<string, CatalogEntry>()
      for (const entry of body.data ?? []) {
        if (typeof entry.id !== "string") continue
        const names = entry.architecture?.input_modalities ?? []
        const modalities = names.flatMap((name) => (CATALOG_MODALITIES[name] === undefined ? [] : [CATALOG_MODALITIES[name] as string]))
        const context = typeof entry.context_length === "number" && Number.isFinite(entry.context_length) && entry.context_length > 0 ? entry.context_length : undefined
        if (modalities.length > 0 || context !== undefined) map.set(entry.id, { modalities, ...(context === undefined ? {} : { context }) })
      }
      this.log.info("model catalog", { models: map.size })
      return map
    } catch (cause) {
      this.log.warn("model catalog unreachable — modalities degrade to text-only", { cause: cause instanceof Error ? cause.message : String(cause) })
      this.catalog = undefined // the next ask retries; a dead catalog is never cached
      return new Map()
    }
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
        yield* foldStream(stream as unknown as AsyncIterable<WireChunk>, new DeltaFold(openRouterLead), log)
      } catch (error) {
        providerFault(error, signal) // §10.13: transient is the wire's, a 4xx refusal teaches
      }
    })()
  }
}
