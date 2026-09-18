import { readFileSync } from "node:fs"
import { parse } from "yaml"
import { Modalities, REASONING_EFFORTS, ADDRESS_FORMATS, MODEL_CONTRACTS, type AddressFormat, type ReasoningEffort, type ModelInteraction, type ModelContract } from "../../model.ts"

/**
 * The model catalog: the machine's parts list for its compute organ. A
 * provider is a wire endpoint speaking a known protocol; a model entry
 * configures one wire model behind a catalog name. The catalog never holds a
 * key — it names the environment variable that does. Protocols: openai (the
 * Responses API, a vendor's or a self-hosted server's), openrouter (the router,
 * with its upstream pins), anthropic (the Messages API, direct), gemini and
 * berry (live sessions). A row's contract is what it is for: generation, the
 * default, writes the window's next turn; decision answers typed questions over
 * a state with probabilities and writes no text (the System One wire, on the
 * router's decisions road), so it has no output cap, no reasoning, no
 * presentation and one host.
 */

type Protocol = "openai" | "openrouter" | "gemini" | "berry" | "anthropic"

type Provider = Readonly<{
  protocol: Protocol
  authEnv: string
  /** Optional endpoint override: an OpenAI-compatible self-hosted server
   * rides the openai protocol with its own base URL. */
  baseUrl?: string
}>

/** What the pinned host charges, USD per million tokens: a fact about the part, never a meter. */
type Price = Readonly<{ input: number; cached?: number; output: number }>

type ModelEntry = Readonly<{
  provider: Provider
  wire: string
  contract: ModelContract
  /** The output ceiling in the model's tokens; 0 for a decision row, which writes no output tokens. */
  maxOutput: number
  price?: Price
  /** The model's context length in its own tokens, when the catalog names it: the capacity of its window. */
  context?: number
  reasoningEffort?: ReasoningEffort
  /** Lowest supported wire effort, verified for this model/endpoint. Unknown
   * capabilities leave provider defaults intact rather than guessing. */
  reasoningFloor?: ReasoningEffort
  /** The upstream is named: a router (the openrouter protocol) serves one wire id from several hosts whose serving
   * stacks differ — measured on minimax/minimax-m3: one host's tool-call parser dropped a third of the model's calls
   * and finished `stop` with the words alone (the machine read an honest halt and the run ended mid-task), the
   * vendor's own host dropped none in 16 — so an entry may pin the hosts it runs on, in order, no fallback beyond. */
  upstream?: readonly string[]
  modalities: Modalities
  interaction: ModelInteraction
  /** Presentation is chosen for the model; it does not change graph identity. */
  addressFormat: AddressFormat
}>

const refuse = (path: string, diagnostic: string): never => {
  throw new Error(`catalog ${path}: ${diagnostic}`)
}
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const positiveInteger = (path: string, value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) refuse(path, "expected a positive integer")
  return value as number
}

const priceOr = (path: string, value: unknown): Price | undefined => {
  if (value === undefined) return undefined
  if (!isRecord(value) || Object.keys(value).some((key) => !["input", "cached", "output"].includes(key))) refuse(path, "a mapping of input, cached (optional) and output, USD per million tokens")
  const rate = (name: "input" | "cached" | "output"): number | undefined => {
    const held = (value as Record<string, unknown>)[name]
    if (held === undefined && name === "cached") return undefined
    if (typeof held !== "number" || !Number.isFinite(held) || held < 0) refuse(`${path}.${name}`, "a non-negative USD amount per million tokens")
    return held as number
  }
  const cached = rate("cached")
  return { input: rate("input")!, output: rate("output")!, ...(cached === undefined ? {} : { cached }) }
}

const wordsOr = (path: string, value: unknown, expected: string): readonly string[] | undefined => {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.some((held) => typeof held !== "string" || held === "")) refuse(path, expected)
  return value as string[]
}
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
    if (protocol !== "openai" && protocol !== "openrouter" && protocol !== "gemini" && protocol !== "berry" && protocol !== "anthropic") {
      refuse(`providers.${name}.protocol`, `unknown protocol ${String(protocol)} — known: openai, openrouter, gemini, anthropic`)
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
    const contract = held["contract"] ?? "generation"
    if (!(MODEL_CONTRACTS as readonly unknown[]).includes(contract)) refuse(`models.${name}.contract`, `expected ${MODEL_CONTRACTS.join(", ")}`)
    const decides = contract === "decision"
    if (decides) {
      if ((provider as Provider).protocol !== "openrouter") refuse(`models.${name}.contract`, "a decision row rides the router's decisions road (the openrouter protocol)")
      for (const field of ["max_output", "reasoning_effort", "reasoning_floor", "address_format", "upstream", "interaction"]) {
        if (held[field] !== undefined) refuse(`models.${name}.${field}`, "a decision row writes no output tokens, reasons in no effort, presents no window and has one host: omit it")
      }
      if (held["context"] === undefined) refuse(`models.${name}.context`, "a decision row names the window its state fits")
    }
    const maxOutput = decides ? 0 : positiveInteger(`models.${name}.max_output`, held["max_output"])
    const context = held["context"] === undefined ? undefined : positiveInteger(`models.${name}.context`, held["context"])
    const reasoningEffort = held["reasoning_effort"]
    if (reasoningEffort !== undefined && !(REASONING_EFFORTS as readonly unknown[]).includes(reasoningEffort)) {
      refuse(`models.${name}.reasoning_effort`, `expected ${REASONING_EFFORTS.join(", ")}`)
    }
    const reasoningFloor = held["reasoning_floor"]
    if (reasoningFloor !== undefined && !(REASONING_EFFORTS as readonly unknown[]).includes(reasoningFloor)) {
      refuse(`models.${name}.reasoning_floor`, `expected ${REASONING_EFFORTS.join(", ")}`)
    }
    const price = priceOr(`models.${name}.price`, held["price"])
    const upstream = wordsOr(`models.${name}.upstream`, held["upstream"], "a non-empty list of upstream host names, in order of preference")
    if (upstream !== undefined && (provider as Provider).protocol !== "openrouter") {
      refuse(`models.${name}.upstream`, "only a router (the openrouter protocol) picks an upstream host — an openai endpoint is its own host")
    }
    if ("vision" in held || "pdf" in held) refuse(`models.${name}.modalities`, "use input/output modality lists instead of legacy flags")
    let modalities: Modalities
    try { modalities = new Modalities(held["modalities"]) }
    catch (error) { refuse(`models.${name}.modalities`, String(error)) }
    if (decides) {
      if (!modalities!.input.includes("text") || modalities!.output.length !== 0) refuse(`models.${name}.modalities`, "a decision row reads text (its state) and writes decisions, not media: output: []")
    } else if (!modalities!.input.length || !modalities!.output.length) refuse(`models.${name}.modalities`, "input and output must be non-empty")
    const interaction = held["interaction"] ?? "request"
    if (interaction !== "request" && interaction !== "live") refuse(`models.${name}.interaction`, "expected request or live")
    if (interaction === "live" && ((provider as Provider).protocol === "openrouter" || (provider as Provider).protocol === "anthropic" || !modalities!.input.includes("audio") || !modalities!.output.includes("audio"))) {
      refuse(`models.${name}.interaction`, "live requires a direct endpoint and audio input/output")
    }
    if ((provider as Provider).protocol === "gemini" && interaction !== "live") refuse(`models.${name}.interaction`, "the Gemini adapter currently supports live interaction")
    const addressFormat = held["address_format"] ?? "line"
    if (!(ADDRESS_FORMATS as readonly unknown[]).includes(addressFormat)) refuse(`models.${name}.address_format`, `expected ${ADDRESS_FORMATS.join(", ")}`)
    models.set(name, {
      provider: provider as Provider,
      wire: wire as string,
      contract: contract as ModelContract,
      maxOutput,
      ...(context === undefined ? {} : { context }),
      ...(price === undefined ? {} : { price }),
      modalities: modalities!,
      interaction: interaction as ModelInteraction,
      addressFormat: addressFormat as AddressFormat,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as ReasoningEffort }),
      ...(reasoningFloor === undefined ? {} : { reasoningFloor: reasoningFloor as ReasoningEffort }),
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

  entry(name: string): ModelEntry {
    const entry = this.#models.get(name)
    if (entry === undefined) throw new Error(`model ${name} is not in the catalog — listed: ${[...this.#models.keys()].join(", ")}`)
    return entry
  }

  /** The generation rows, the ones a frame runs on, by interaction when asked; a decision row is never among them. */
  names(interaction?: ModelInteraction): readonly string[] {
    return Object.freeze([...this.#models].filter(([, entry]) => entry.contract === "generation" && (interaction === undefined || entry.interaction === interaction)).map(([name]) => name))
  }

  /** The decision rows: the ones ModelFactory.decide opens. */
  decisions(): readonly string[] {
    return Object.freeze([...this.#models].filter(([, entry]) => entry.contract === "decision").map(([name]) => name))
  }
}
