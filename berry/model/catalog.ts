import { readFileSync } from "node:fs"
import { parse } from "yaml"

/**
 * The model catalog: the machine's parts list for its compute organ. A
 * provider is a wire endpoint speaking a known protocol; a model entry
 * seats one wire model behind a catalog name. The catalog never holds a
 * key — it names the environment variable that does.
 */

export type Protocol = "openai-chat"

export type Provider = Readonly<{
  name: string
  protocol: Protocol
  baseUrl: string
  authEnv: string
  /** The dialect nuance for the output watchdog: which wire field caps
   * completion length on this endpoint. */
  maxTokensParam: "max_tokens" | "max_completion_tokens"
}>

export type ModelEntry = Readonly<{
  name: string
  provider: Provider
  wire: string
  window?: number
  maxOutput?: number
  temperature?: number
}>

export type Catalog = Readonly<{
  providers: ReadonlyMap<string, Provider>
  models: ReadonlyMap<string, ModelEntry>
}>

const isObject = (value: unknown): value is { [key: string]: unknown } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const refuse = (path: string, teaching: string): never => {
  throw new Error(`catalog ${path}: ${teaching}`)
}

const numberOr = (path: string, value: unknown): number | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value)) refuse(path, "expected a finite number")
  return value as number
}

export const parseCatalog = (text: string): Catalog => {
  const root: unknown = parse(text)
  if (!isObject(root)) refuse("", "the catalog is a mapping with providers: and models:")
  const doc = root as { [key: string]: unknown }

  const providers = new Map<string, Provider>()
  const rawProviders = doc["providers"]
  if (!isObject(rawProviders)) refuse("providers", "a mapping of provider name to endpoint description")
  for (const [name, raw] of Object.entries(rawProviders as { [key: string]: unknown })) {
    if (!isObject(raw)) refuse(`providers.${name}`, "a mapping")
    const held = raw as { [key: string]: unknown }
    const protocol = held["protocol"]
    if (protocol !== "openai-chat") {
      refuse(`providers.${name}.protocol`, `unknown protocol ${String(protocol)} — known: openai-chat`)
    }
    const baseUrl = held["base_url"]
    if (typeof baseUrl !== "string" || baseUrl === "") refuse(`providers.${name}.base_url`, "the endpoint URL")
    const authEnv = held["auth_env"]
    if (typeof authEnv !== "string" || authEnv === "") {
      refuse(`providers.${name}.auth_env`, "the name of the environment variable holding the key")
    }
    const rawParam = held["max_tokens_param"] ?? "max_tokens"
    if (rawParam !== "max_tokens" && rawParam !== "max_completion_tokens") {
      refuse(`providers.${name}.max_tokens_param`, "max_tokens or max_completion_tokens")
    }
    providers.set(name, {
      name,
      protocol: protocol as Protocol,
      baseUrl: (baseUrl as string).replace(/\/$/, ""),
      authEnv: authEnv as string,
      maxTokensParam: rawParam as "max_tokens" | "max_completion_tokens",
    })
  }

  const models = new Map<string, ModelEntry>()
  const rawModels = doc["models"]
  if (!isObject(rawModels)) refuse("models", "a mapping of catalog name to model entry")
  for (const [name, raw] of Object.entries(rawModels as { [key: string]: unknown })) {
    if (!isObject(raw)) refuse(`models.${name}`, "a mapping")
    const held = raw as { [key: string]: unknown }
    const providerName = held["provider"]
    if (typeof providerName !== "string") refuse(`models.${name}.provider`, "the name of a listed provider")
    const provider = providers.get(providerName as string)
    if (provider === undefined) {
      refuse(`models.${name}.provider`, `unknown provider ${String(providerName)} — listed: ${[...providers.keys()].join(", ")}`)
    }
    const wire = held["wire"]
    if (typeof wire !== "string" || wire === "") refuse(`models.${name}.wire`, "the model id the wire understands")
    const window = numberOr(`models.${name}.window`, held["window"])
    const maxOutput = numberOr(`models.${name}.max_output`, held["max_output"])
    const temperature = numberOr(`models.${name}.temperature`, held["temperature"])
    models.set(name, {
      name,
      provider: provider as Provider,
      wire: wire as string,
      ...(window === undefined ? {} : { window }),
      ...(maxOutput === undefined ? {} : { maxOutput }),
      ...(temperature === undefined ? {} : { temperature }),
    })
  }

  return { providers, models }
}

export const readCatalog = (path: string): Catalog => parseCatalog(readFileSync(path, "utf8"))
