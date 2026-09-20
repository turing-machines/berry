import type { Logger, WireSink } from "../../utils/log.ts"
import type { ModelCatalog } from "./model-catalog.ts"
import type { Model, ReasoningEffort, LiveOptions, LiveSession, Classifier } from "../../model.ts"
import { ResponsesModel } from "./responses/responses-model.ts"
import { AnthropicModel } from "./anthropic/anthropic-model.ts"
import { ModelScheduler } from "./model-scheduler.ts"
import { MiniMaxResponsesDialect } from "./minimax/minimax-responses.ts"
import { MiMoResponsesDialect } from "./xiaomi/mimo-responses.ts"
import { OpenAIRealtimeSession } from "./openai/realtime-session.ts"
import { GeminiLiveSession } from "./gemini/live-session.ts"
import { RemoteLiveSession } from "./remote/live-session.ts"
import { ClassifierModel } from "./systemone/classifier-model.ts"

export type ModelFactoryOptions = Readonly<{
  catalog: ModelCatalog
  authority: (name: string) => Readonly<{ environment: Readonly<Record<string, string | undefined>>; authentication?: "required" | "none" }>
  maxAttempts: number
  maxRequestBytes: number
  timeoutMs: number
  /** One classification attempt's clock; CLASSIFY_ATTEMPT_MS by default, never past timeoutMs. */
  classifyTimeoutMs?: number
  streamIdleMs?: number
  patienceMs?: number
  maxConcurrency?: number
  fetch: typeof globalThis.fetch
  log?: Logger
  wire?: WireSink | undefined
}>

/** One classification attempt's clock. A classifier answers in one forward pass (Jev 2026-09-19: about 0.4 s a check),
 * so an attempt silent for ten of those is lost and the retry loop asks again, under the same operation identity. The
 * clock was the generation's, 600 s as deployed, which outlives every bound a classification is asked under (2.5 to
 * 25 s): a slow answer was never retried, only lost with its asker's bound (2026-09-20: a completion check admitted a
 * task's return unchecked at 5 s). */
const CLASSIFY_ATTEMPT_MS = 4000
/** Interactive decisions have a shorter total retry budget than open-ended generation. */
const CLASSIFY_PATIENCE_MS = 25_000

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
    if (entry.class === "classifier") throw new Error(`model ${name} classifies and does not generate: open it with ModelFactory.classify`)
    if (entry.class === "live") throw new Error(`model ${name} requires a live session`)
    if (entry.provider.protocol === "gemini") throw new Error("Gemini requires the live adapter")
    if (entry.provider.protocol === "berry") throw new Error("Berry remote protocol requires a live session")
    const authority = this.#options.authority(name)
    const key = authority.environment[entry.provider.authEnv]
    if (!key && authority.authentication !== "none") throw new Error(`model ${name}: set ${entry.provider.authEnv}`)
    const options = {
      key: key ?? "",
      ...(authority.authentication === "none" ? { authentication: "none" as const } : {}),
      model: entry.wire,
      ...(entry.provider.baseUrl === undefined ? {} : { endpoint: entry.provider.baseUrl }),
      maxOutput: overrides?.maxOutput ?? entry.maxOutput,
      modalities: entry.modalities,
      addressFormat: entry.addressFormat,
      structuredOutput: entry.structuredOutput,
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
    const { upstream: _upstream, authentication: _authentication, ...direct } = options
    const model: Model = entry.provider.protocol === "anthropic" ? new AnthropicModel(direct) : new ResponsesModel({ ...options, provider: entry.provider.protocol,
      ...(entry.provider.protocol === "openrouter" && entry.wire.startsWith("minimax/") ? { dialect: new MiniMaxResponsesDialect() }
        : entry.provider.protocol === "openrouter" && entry.wire.startsWith("xiaomi/") ? { dialect: new MiMoResponsesDialect() } : {}),
    })
    const scheduler = this.#scheduler
    return scheduler === undefined ? model : { generate: (context, signal, options) => scheduler.generate(model, context, signal, options) }
  }

  /** A classifier row as the Classifier port: the System One wire on the router's decisions road, or on a gateway's own
   * base URL. Classifications are one exchange each and light, so the generation scheduler does not queue them. */
  classify(name: string): Classifier {
    const entry = this.#options.catalog.entry(name)
    if (entry.class !== "classifier") throw new Error(`model ${name} generates and does not classify: open it with ModelFactory.create`)
    if (entry.provider.protocol !== "openrouter") throw new Error(`model ${name}: the decisions road rides the router`)
    const authority = this.#options.authority(name)
    const key = authority.environment[entry.provider.authEnv]
    if (!key) throw new Error(`model ${name}: set ${entry.provider.authEnv}`)
    return new ClassifierModel({
      provider: "openrouter", key, model: entry.wire,
      ...(entry.provider.baseUrl === undefined ? {} : { endpoint: entry.provider.baseUrl }),
      maxRequestBytes: this.#options.maxRequestBytes, maxAttempts: this.#options.maxAttempts,
      timeoutMs: Math.min(this.#options.timeoutMs, this.#options.classifyTimeoutMs ?? CLASSIFY_ATTEMPT_MS),
      patienceMs: Math.min(this.#options.patienceMs || CLASSIFY_PATIENCE_MS, CLASSIFY_PATIENCE_MS),
      fetch: this.#options.fetch,
      ...(this.#options.log === undefined ? {} : { log: this.#options.log }),
      ...(this.#options.wire === undefined ? {} : { wire: this.#options.wire }),
    })
  }

  openLive(name: string, options: LiveOptions, overrides?: Readonly<{ maxOutput?: number }>): Promise<LiveSession> {
    const entry = this.#options.catalog.entry(name)
    if (entry.class === "classifier") throw new Error(`model ${name} classifies and does not generate: open it with ModelFactory.classify`)
    if (entry.class !== "live") throw new Error(`model ${name} does not support live interaction`)
    const key = this.#options.authority(name).environment[entry.provider.authEnv]
    if (!key) throw new Error(`model ${name}: set ${entry.provider.authEnv}`)
    if (entry.provider.protocol === "berry") {
      if (!entry.provider.baseUrl) throw new Error("remote live model requires an endpoint")
      return RemoteLiveSession.open(entry.provider.baseUrl, key, entry.wire, options)
    }
    const adapter = entry.provider.protocol === "gemini" ? GeminiLiveSession : OpenAIRealtimeSession
    return adapter.open({ ...options, key, model: entry.wire, maxOutput: Math.min(overrides?.maxOutput ?? entry.maxOutput, entry.maxOutput), modalities: entry.modalities,
      maxRequestBytes: this.#options.maxRequestBytes, timeoutMs: this.#options.timeoutMs, addressFormat: entry.addressFormat,
      ...(entry.provider.baseUrl === undefined ? {} : { endpoint: entry.provider.baseUrl }) })
  }
}
