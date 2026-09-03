import { readFileSync } from "node:fs"
import { parse } from "yaml"

export type Price = Readonly<{
  input: number
  output: number
  cachedInput?: number
  cacheWrite?: number
}>


/**
 * The model catalog: the machine's parts list for its compute organ. A
 * provider is a wire endpoint speaking a known protocol; a model entry
 * configures one wire model behind a catalog name. The catalog never holds a
 * key — it names the environment variable that does.
 *
 * Modalities: `input_modalities` and `output_modalities` name what the
 * model takes in and puts out (text, image, …). Text is every model's
 * floor and the default; the words are open — an unknown modality parses
 * fine and simply finds no consumer yet.
 */

export type Protocol = "openai" | "openrouter"
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

export type Provider = Readonly<{
  protocol: Protocol
  authEnv: string
  /** Optional endpoint override: an OpenAI-compatible self-hosted server
   * rides the openai protocol with its own base URL. */
  baseUrl?: string
}>

export type ModelEntry = Readonly<{
  provider: Provider
  wire: string
  /** Provider-advertised token limits; required facts of every model row. */
  contextWindow: number
  maxOutput: number
  /** THE PRICE FACTS: USD per million tokens as the row states them — input,
   * output, and the cached and cache-written parts of the input. A row
   * without a price yields a cost of unknown basis, never zero. */
  price?: Price
  /** The modalities the model takes in and puts out; text is the floor. */
  inputModalities: readonly string[]
  outputModalities: readonly string[]
  temperature?: number
  reasoningEffort?: ReasoningEffort
  /** THE UPSTREAM IS NAMED: a router (the openrouter protocol) serves one wire id from several hosts whose serving
   * stacks differ — measured on minimax/minimax-m3: one host's tool-call parser dropped a third of the model's calls
   * and finished `stop` with the words alone (the machine read an honest halt and the run ended mid-task), the
   * vendor's own host dropped none in 16 — so an entry may pin the hosts it runs on, in order, no fallback beyond. */
  upstream?: readonly string[]
}>

const refuse = (path: string, diagnostic: string): never => {
  throw new Error(`catalog ${path}: ${diagnostic}`)
}

const numberOr = (path: string, value: unknown): number | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value)) refuse(path, "expected a finite number")
  return value as number
}

const positiveInteger = (path: string, value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) refuse(path, "expected a positive integer")
  return value as number
}

const priceOr = (path: string, value: unknown): Price | undefined => {
  if (value === undefined) return undefined
  if (!isRecord(value)) refuse(path, "a mapping of input, output, and optional cached_input, cache_write — USD per million tokens")
  const held = value as { [key: string]: unknown }
  const rate = (name: string, required: boolean): number | undefined => {
    const raw = held[name]
    if (raw === undefined) {
      if (required) refuse(`${path}.${name}`, "USD per million tokens")
      return undefined
    }
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) refuse(`${path}.${name}`, "a non-negative finite number (USD per million tokens)")
    return raw as number
  }
  const foreign = Object.keys(held).find((key) => !["input", "output", "cached_input", "cache_write"].includes(key))
  if (foreign !== undefined) refuse(`${path}.${foreign}`, "not a price field — the fields are input, output, cached_input, cache_write")
  const cachedInput = rate("cached_input", false)
  const cacheWrite = rate("cache_write", false)
  return {
    input: rate("input", true) as number,
    output: rate("output", true) as number,
    ...(cachedInput === undefined ? {} : { cachedInput }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  }
}

const wordsOr = (path: string, value: unknown, expected: string): readonly string[] | undefined => {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.some((held) => typeof held !== "string" || held === "")) refuse(path, expected)
  return value as string[]
}
const modalitiesOr = (path: string, value: unknown): readonly string[] | undefined => wordsOr(path, value, "a non-empty list of modality words (text, image, …)")
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseCatalog = (text: string): ReadonlyMap<string, ModelEntry> => {
  const root: unknown = parse(text)
  if (!isRecord(root)) refuse("", "the catalog is a mapping with providers: and models:")
  const doc = root as { [key: string]: unknown }

  const providers = new Map<string, Provider>()
  const rawProviders = doc["providers"]
  if (!isRecord(rawProviders)) refuse("providers", "a mapping of provider name to endpoint description")
  for (const [name, raw] of Object.entries(rawProviders as { [key: string]: unknown })) {
    if (!isRecord(raw)) refuse(`providers.${name}`, "a mapping")
    const held = raw as { [key: string]: unknown }
    const protocol = held["protocol"]
    if (protocol !== "openai" && protocol !== "openrouter") {
      refuse(`providers.${name}.protocol`, `unknown protocol ${String(protocol)} — known: openai, openrouter`)
    }
    const authEnv = held["auth_env"]
    if (typeof authEnv !== "string" || authEnv === "") {
      refuse(`providers.${name}.auth_env`, "the name of the environment variable holding the key")
    }
    const baseUrl = held["base_url"]
    if (baseUrl !== undefined && (typeof baseUrl !== "string" || baseUrl === "")) {
      refuse(`providers.${name}.base_url`, "the endpoint URL, or omit for the vendor default")
    }
    providers.set(name, {
      protocol: protocol as Protocol,
      authEnv: authEnv as string,
      ...(baseUrl === undefined ? {} : { baseUrl: (baseUrl as string).replace(/\/$/, "") }),
    })
  }

  const models = new Map<string, ModelEntry>()
  const rawModels = doc["models"]
  if (!isRecord(rawModels)) refuse("models", "a mapping of catalog name to model entry")
  for (const [name, raw] of Object.entries(rawModels as { [key: string]: unknown })) {
    if (!isRecord(raw)) refuse(`models.${name}`, "a mapping")
    const held = raw as { [key: string]: unknown }
    const providerName = held["provider"]
    if (typeof providerName !== "string") refuse(`models.${name}.provider`, "the name of a listed provider")
    const provider = providers.get(providerName as string)
    if (provider === undefined) {
      refuse(`models.${name}.provider`, `unknown provider ${String(providerName)} — listed: ${[...providers.keys()].join(", ")}`)
    }
    const wire = held["wire"]
    if (typeof wire !== "string" || wire === "") refuse(`models.${name}.wire`, "the model id the wire understands")
    const maxOutput = positiveInteger(`models.${name}.max_output`, held["max_output"])
    const temperature = numberOr(`models.${name}.temperature`, held["temperature"])
    const reasoningEffort = held["reasoning_effort"]
    if (reasoningEffort !== undefined && !(REASONING_EFFORTS as readonly unknown[]).includes(reasoningEffort)) {
      refuse(`models.${name}.reasoning_effort`, `expected ${REASONING_EFFORTS.join(", ")}`)
    }
    const contextWindow = positiveInteger(`models.${name}.context_window`, held["context_window"])
    if (maxOutput >= contextWindow) refuse(`models.${name}.max_output`, "must be smaller than context_window")
    const upstream = wordsOr(`models.${name}.upstream`, held["upstream"], "a non-empty list of upstream host names, in order of preference")
    if (upstream !== undefined && (provider as Provider).protocol !== "openrouter") {
      refuse(`models.${name}.upstream`, "only a router (the openrouter protocol) picks an upstream host — an openai endpoint is its own host")
    }
    const inputModalities = modalitiesOr(`models.${name}.input_modalities`, held["input_modalities"]) ?? ["text"]
    const outputModalities = modalitiesOr(`models.${name}.output_modalities`, held["output_modalities"]) ?? ["text"]
    const price = priceOr(`models.${name}.price`, held["price"])
    models.set(name, {
      provider: provider as Provider,
      wire: wire as string,
      contextWindow,
      maxOutput,
      inputModalities,
      outputModalities,
      ...(price === undefined ? {} : { price }),
      ...(temperature === undefined ? {} : { temperature }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as ReasoningEffort }),
      ...(upstream === undefined ? {} : { upstream }),
    })
  }

  return models
}

export class ModelCatalog {
  readonly #models: ReadonlyMap<string, ModelEntry>

  private constructor(models: ReadonlyMap<string, ModelEntry>) {
    this.#models = models
  }

  static fromText(text: string): ModelCatalog {
    return new ModelCatalog(parseCatalog(text))
  }

  static fromFile(path: string): ModelCatalog {
    return ModelCatalog.fromText(readFileSync(path, "utf8"))
  }

  /** Every name the catalog lists — what an operator may select. */
  get names(): readonly string[] {
    return [...this.#models.keys()]
  }

  entry(name: string): ModelEntry {
    const entry = this.#models.get(name)
    if (entry === undefined) throw new Error(`model ${name} is not in the catalog — listed: ${[...this.#models.keys()].join(", ")}`)
    return entry
  }
}
