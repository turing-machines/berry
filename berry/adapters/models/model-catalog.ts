import { readFileSync } from "node:fs"
import { parse } from "yaml"
import { Modalities, REASONING_EFFORTS, ADDRESS_FORMATS, MODEL_CLASSES, ROLE_NAME, type AddressFormat, type ReasoningEffort, type ModelClass } from "../../model.ts"

/**
 * The model catalog: the machine's parts list for its compute organ. A
 * provider is a wire endpoint speaking a known protocol; a model entry
 * configures one wire model behind a catalog name. The catalog never holds a
 * key — it names the environment variable that does. Protocols: openai (the
 * Responses API, a vendor's or a self-hosted server's), openrouter (the router,
 * with ordered upstream preferences), anthropic (the Messages API, direct), gemini and
 * berry (live sessions). A row's class is what it is for, one axis: generation,
 * the default, writes the window's next turn; live hears and speaks in duplex on
 * a direct endpoint; classifier answers typed questions over a state with
 * probabilities and writes no text (the System One wire, on the router's
 * decisions road), so it has no output cap, no reasoning, no presentation and
 * one host. The roles section binds names to rows: a class name is the
 * default row of that class, any other name is a program's own binding.
 */

type Protocol = "openai" | "openrouter" | "gemini" | "berry" | "anthropic"

type Provider = Readonly<{
  protocol: Protocol
  authEnv: string
  /** Optional endpoint override: an OpenAI-compatible self-hosted server
   * rides the openai protocol with its own base URL. */
  baseUrl?: string
}>

/** Declared prices in USD per million tokens: catalog information, never a meter. */
type Price = Readonly<{ input: number; cached?: number; output: number }>

type ModelEntry = Readonly<{
  provider: Provider
  wire: string
  class: ModelClass
  /** The output ceiling in the model's tokens; 0 for a classifier row, which writes no output tokens. */
  maxOutput: number
  /** Native JSON Schema output on this model/endpoint; absence in source means false. */
  structuredOutput: boolean
  price?: Price
  /** The model's context length in its own tokens, when the catalog names it: the capacity of its window. */
  context?: number
  /** The input a request may hold, the window pressure and the byte wall are measured against: the context less the
   * output a generation may write, since a router refuses a request whose input and max_output together exceed the
   * context. Stan staging trace 2026-09-23: 296 602 input and 262 144 output tokens over MiniMax's 524 288, measured
   * against a catalog context of 1 048 576 that no pinned host served, met HTTP 400 and the task died. */
  window?: number
  reasoningEffort?: ReasoningEffort
  /** Lowest supported wire effort, verified for this model/endpoint. Unknown
   * capabilities leave provider defaults intact rather than guessing. */
  reasoningFloor?: ReasoningEffort
  /** Preferred OpenRouter hosts in order. The router may fail over to other compatible hosts of this same model. */
  upstream?: readonly string[]
  modalities: Modalities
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
type Parsed = Readonly<{ models: ReadonlyMap<string, ModelEntry>; roles: ReadonlyMap<string, string> }>

const parseCatalog = (text: string): Parsed => {
  const root: unknown = parse(text)
  if (!isRecord(root)) refuse("", "the catalog is a mapping with providers: and models:")
  const doc = root as { [key: string]: unknown }
  for (const key of Object.keys(doc)) if (!["providers", "models", "roles"].includes(key)) refuse(key, "unknown section; the catalog has providers:, models: and roles:")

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
    if (held["interaction"] !== undefined) refuse(`models.${name}.interaction`, "retired: say class: live")
    if (held["contract"] !== undefined) refuse(`models.${name}.contract`, "retired: say class: classifier")
    const cls = held["class"] ?? "generation"
    if (!(MODEL_CLASSES as readonly unknown[]).includes(cls)) refuse(`models.${name}.class`, `expected ${MODEL_CLASSES.join(", ")}`)
    const classifies = cls === "classifier"
    const structuredOutput = held["structured_output"] === undefined ? false : held["structured_output"]
    if (typeof structuredOutput !== "boolean") refuse(`models.${name}.structured_output`, "expected a boolean")
    if (structuredOutput && cls !== "generation") refuse(`models.${name}.structured_output`, "native JSON Schema output requires a generation row")
    if (classifies) {
      if ((provider as Provider).protocol !== "openrouter") refuse(`models.${name}.class`, "a classifier row rides the router's decisions road (the openrouter protocol)")
      for (const field of ["max_output", "reasoning_effort", "reasoning_floor", "address_format", "upstream"]) {
        if (held[field] !== undefined) refuse(`models.${name}.${field}`, "a classifier row writes no output tokens, reasons in no effort, presents no window and has one host: omit it")
      }
      if (held["context"] === undefined) refuse(`models.${name}.context`, "a classifier row names the window its state fits")
    }
    const maxOutput = classifies ? 0 : positiveInteger(`models.${name}.max_output`, held["max_output"])
    const context = held["context"] === undefined ? undefined : positiveInteger(`models.${name}.context`, held["context"])
    if (context !== undefined && cls === "generation" && maxOutput >= context) refuse(`models.${name}.max_output`, `${maxOutput} leaves no input in a context of ${context}: a request's input and output share it`)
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
    if (classifies) {
      if (!modalities!.input.includes("text") || modalities!.output.length !== 0) refuse(`models.${name}.modalities`, "a classifier row reads text (its state) and writes classifications, not media: output: []")
    } else if (!modalities!.input.length || !modalities!.output.length) refuse(`models.${name}.modalities`, "input and output must be non-empty")
    if (cls === "live" && ((provider as Provider).protocol === "openrouter" || (provider as Provider).protocol === "anthropic" || !modalities!.input.includes("audio") || !modalities!.output.includes("audio"))) {
      refuse(`models.${name}.class`, "live requires a direct endpoint and audio input/output")
    }
    if ((provider as Provider).protocol === "gemini" && cls !== "live") refuse(`models.${name}.class`, "the Gemini adapter currently supports the live class")
    const addressFormat = held["address_format"] ?? "line"
    if (!(ADDRESS_FORMATS as readonly unknown[]).includes(addressFormat)) refuse(`models.${name}.address_format`, `expected ${ADDRESS_FORMATS.join(", ")}`)
    models.set(name, {
      provider: provider as Provider,
      wire: wire as string,
      class: cls as ModelClass,
      maxOutput,
      structuredOutput: structuredOutput as boolean,
      // A live session's duplex turn reserves no output in its context: its window is the context.
      ...(context === undefined ? {} : { context, window: cls === "generation" ? context - maxOutput : context }),
      ...(price === undefined ? {} : { price }),
      modalities: modalities!,
      addressFormat: addressFormat as AddressFormat,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as ReasoningEffort }),
      ...(reasoningFloor === undefined ? {} : { reasoningFloor: reasoningFloor as ReasoningEffort }),
      ...(upstream === undefined ? {} : { upstream }),
    })
  }

  const roles = new Map<string, string>()
  const rawRoles = doc["roles"]
  if (rawRoles !== undefined) {
    if (!isRecord(rawRoles)) refuse("roles", "a mapping of role name to the name of a row")
    for (const [role, row] of Object.entries(rawRoles as { [key: string]: unknown })) {
      if (!ROLE_NAME.test(role)) refuse(`roles.${role}`, "a role is named as a tool is: letters, digits, _ and -")
      if (typeof row !== "string" || !models.has(row)) refuse(`roles.${role}`, `the name of a row of this catalog — listed: ${[...models.keys()].join(", ")}`)
      const named = row as string
      if ((MODEL_CLASSES as readonly string[]).includes(role) && models.get(named)!.class !== role) refuse(`roles.${role}`, `the ${role} role names a ${role} row; ${named} is a ${models.get(named)!.class} row`)
      roles.set(role, named)
    }
  }
  return { models, roles }
}

export class ModelCatalog {
  readonly #models: ReadonlyMap<string, ModelEntry>
  readonly #roles: ReadonlyMap<string, string>

  private constructor({ models, roles }: Parsed) {
    this.#models = models
    this.#roles = roles
  }

  static fromText(text: string): ModelCatalog {
    return new ModelCatalog(parseCatalog(text))
  }

  static fromFile(path: string): ModelCatalog {
    return ModelCatalog.fromText(readFileSync(path, "utf8"))
  }

  /** A catalog projected by another version of the software, a Cloud newer than the Desktop's runtime: a row this
   * parser cannot read is dropped with its reason, and so is a role that named it, instead of refusing the whole
   * catalog and the boot with it (desktop 2026-09-18: a classifier row without max_output stopped an older runtime at
   * load-package). The rows that stand are the law as ever; what was dropped is said, never silent. */
  static fromProjection(text: string, dropped?: (row: string, reason: string) => void): ModelCatalog {
    const root: unknown = parse(text)
    if (!isRecord(root)) return ModelCatalog.fromText(text)
    const doc = { ...(root as Record<string, unknown>) }
    for (let attempt = 0; attempt < 64; attempt += 1) {
      try { return ModelCatalog.fromText(JSON.stringify(doc)) } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const row = /^catalog models\.([^.:]+)(?:\.[^:]*)?: (.*)$/s.exec(message)
        const role = /^catalog roles\.([^.:]+): (.*)$/s.exec(message)
        if (row !== null && isRecord(doc["models"]) && row[1]! in (doc["models"] as Record<string, unknown>)) {
          const models = { ...(doc["models"] as Record<string, unknown>) }
          delete models[row[1]!]
          doc["models"] = models
          if (isRecord(doc["roles"])) doc["roles"] = Object.fromEntries(Object.entries(doc["roles"] as Record<string, unknown>).filter(([, held]) => held !== row[1]))
          dropped?.(row[1]!, row[2]!)
        } else if (role !== null && isRecord(doc["roles"]) && role[1]! in (doc["roles"] as Record<string, unknown>)) {
          const roles = { ...(doc["roles"] as Record<string, unknown>) }
          delete roles[role[1]!]
          doc["roles"] = roles
          dropped?.(`roles.${role[1]!}`, role[2]!)
        } else throw error
      }
    }
    throw new Error("the projected catalog could not be read")
  }

  entry(name: string): ModelEntry {
    const entry = this.#models.get(name)
    if (entry === undefined) throw new Error(`model ${name} is not in the catalog — listed: ${[...this.#models.keys()].join(", ")}`)
    return entry
  }

  /** The rows of a class, the generation rows unless asked otherwise: the ones a frame of that class runs on. */
  names(cls: ModelClass = "generation"): readonly string[] {
    return Object.freeze([...this.#models].filter(([, entry]) => entry.class === cls).map(([name]) => name))
  }

  /** The row a role names, when the catalog names one. */
  role(name: string): string | undefined {
    return this.#roles.get(name)
  }

  /** The names the catalog binds. */
  roles(): ReadonlyMap<string, string> {
    return this.#roles
  }

  /** The default row of a class: the one the roles name, else the one row of the class when there is exactly one,
   * since a single row is no choice; among several, an unnamed default would be the order's and is none. */
  classRow(cls: ModelClass): string | undefined {
    const named = this.#roles.get(cls)
    if (named !== undefined) return named
    const rows = this.names(cls)
    return rows.length === 1 ? rows[0] : undefined
  }
}
