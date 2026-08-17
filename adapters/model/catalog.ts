import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { parseYaml } from "../yaml.ts"
import { isJsonObject } from "../../core/json.ts"
import type { ModelCard, ModelEntry } from "../../ports/model.ts"
import type { Log } from "../../ports/log.ts"
import { SILENT } from "../../ports/log.ts"

/**
 * THE CATALOG SHEETS (§10.22): the static half of the card knowledge
 * as DATA, never code. Capability facts are declarative by nature —
 * a model's window, dial and sampling support are the same kind of
 * fact whoever ships it — so they live in `catalog/*.yaml`, one
 * document per provider, and adding a model is a line in a sheet (or
 * a whole new sheet beside the others), zero code. The code below is
 * only the loader: it compiles sheets into per-provider answerers the
 * adapters consult as their family table. The boundary holds: sheets
 * state WHETHER; HOW to spell anything on a wire stays absorbed in
 * the adapters (§10.17), and a live provider catalog still outranks
 * any sheet where both exist (§10.22 — hand lists go stale).
 *
 * Sheet shape (YAML, fields 1:1 with the port's ModelCard):
 *   provider: openai
 *   curated: [gpt-4o, gpt-5]            # what a picker offers, oldest→newest
 *   models:                              # exact ids
 *     gpt-5: { contextWindow: 400000, temperature: false, ... }
 *   families:                            # regex → card, FIRST match wins
 *     - match: "^o[134](-|$)"
 *       card: { reasoning: { mandatory: true, stallFloorMs: 600000 } }
 *
 * Layering (the aider lesson — exact entry → family heuristic):
 * `models` beats `families`; across files (lexicographic order) a
 * later file's exact entry replaces an earlier one's and its families
 * match FIRST — so a drop-in override sheet (a vendor import, a user
 * patch) wins without editing what it patches. A malformed sheet or
 * field degrades charitably: known fields of the right type are read,
 * everything else is ignored and logged — a typo never downs the boot.
 */
export type ProviderSheet = Readonly<{
  provider: string
  curated: readonly string[]
  card(model: string): ModelCard | undefined
  /** §10.22: the provider-wide stall floor for reasoning rows whose
   * live catalog states WHETHER but never HOW LONG — the sheet's
   * DATA, filled by the adapter onto rows that reason; a floor
   * hardcoded in adapter source was the very "static half in source"
   * the card law outlaws. */
  reasoningStallFloorMs?: number
}>

export type Catalog = ReadonlyMap<string, ProviderSheet>

const strings = (raw: unknown): readonly string[] | undefined =>
  Array.isArray(raw) && raw.length > 0 && raw.every((held) => typeof held === "string") ? (raw as readonly string[]) : undefined

/** The one positive-number reading every card producer shares. */
export const positive = (raw: unknown): number | undefined => (typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined)

const readDial = (raw: unknown): NonNullable<ModelCard["reasoning"]>["dial"] | undefined => {
  if (!isJsonObject(raw)) return undefined
  if (raw["kind"] === "effort") {
    const levels = strings(raw["levels"])
    return levels === undefined ? undefined : { kind: "effort", levels }
  }
  if (raw["kind"] === "budget") {
    const min = positive(raw["min"])
    const max = positive(raw["max"])
    return min === undefined || max === undefined ? undefined : { kind: "budget", min, max }
  }
  if (raw["kind"] === "toggle") return { kind: "toggle" }
  return undefined
}

const readReasoning = (raw: unknown): ModelCard["reasoning"] | undefined => {
  if (!isJsonObject(raw)) return undefined
  const dial = readDial(raw["dial"])
  const stallFloorMs = positive(raw["stallFloorMs"])
  const reasoning = {
    ...(dial === undefined ? {} : { dial }),
    ...(raw["mandatory"] === true ? { mandatory: true } : {}),
    ...(stallFloorMs === undefined ? {} : { stallFloorMs }),
  }
  return Object.keys(reasoning).length === 0 ? undefined : reasoning
}

/** The one charitable card reader: known fields of the right type are
 * read, everything else is ignored — a sheet can never smuggle a
 * shape the port did not declare. */
export const readCard = (raw: unknown): ModelCard | undefined => {
  if (!isJsonObject(raw)) return undefined
  const modalities = strings(raw["modalities"])
  const outputModalities = strings(raw["outputModalities"])
  const contextWindow = positive(raw["contextWindow"])
  const outputLimit = positive(raw["outputLimit"])
  const reasoning = readReasoning(raw["reasoning"])
  const card: ModelCard = {
    ...(modalities === undefined ? {} : { modalities }),
    ...(outputModalities === undefined ? {} : { outputModalities }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(outputLimit === undefined ? {} : { outputLimit }),
    ...(raw["live"] === true ? { live: true } : {}),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(typeof raw["temperature"] === "boolean" || typeof raw["temperature"] === "number" ? { temperature: raw["temperature"] as boolean | number } : {}),
    ...(typeof raw["parallelCalls"] === "boolean" ? { parallelCalls: raw["parallelCalls"] } : {}),
    ...(typeof raw["label"] === "string" && raw["label"] !== "" ? { label: raw["label"] } : {}),
  }
  return Object.keys(card).length === 0 ? undefined : card
}

/** §10.22: static and live knowledge of one model as ONE card — the
 * live catalog outranks the sheet field by field; the sheet fills
 * what the live row does not state (a stall floor, a label). */
export const mergeCards = (sheet: ModelCard | undefined, live: ModelCard | undefined): ModelCard | undefined => {
  if (sheet === undefined) return live
  if (live === undefined) return sheet
  return {
    ...sheet,
    ...live,
    ...(sheet.reasoning === undefined && live.reasoning === undefined ? {} : { reasoning: { ...sheet.reasoning, ...live.reasoning } }),
  }
}

/** §10.22: the sheet-only provider listing every static dialect shares —
 * the curated ids in sheet order, each wearing its card where the sheet
 * states one. */
export const sheetEntries = (provider: string, sheet: ProviderSheet | undefined): readonly ModelEntry[] =>
  (sheet?.curated ?? []).map((model) => {
    const card = sheet?.card(model)
    return { ref: { provider, model }, ...(card === undefined ? {} : { card }) }
  })

type Family = Readonly<{ match: RegExp; card: ModelCard }>

type Building = { curated: string[]; models: Map<string, ModelCard>; families: Family[]; reasoningStallFloorMs?: number }

const compile = (provider: string, built: Building): ProviderSheet => ({
  provider,
  curated: [...new Set(built.curated)],
  card: (model: string): ModelCard | undefined => {
    const exact = built.models.get(model)
    if (exact !== undefined) return exact
    const id = model.toLowerCase()
    for (const family of built.families) {
      if (family.match.test(id)) return family.card
    }
    return undefined
  },
  ...(built.reasoningStallFloorMs === undefined ? {} : { reasoningStallFloorMs: built.reasoningStallFloorMs }),
})

/** Fold one parsed sheet document into a provider's building state. */
const foldSheet = (raw: unknown, into: Map<string, Building>, warn: (note: string) => void): void => {
  if (!isJsonObject(raw) || typeof raw["provider"] !== "string" || raw["provider"] === "") {
    warn("a sheet without a provider name is inert")
    return
  }
  const provider = raw["provider"]
  const built = into.get(provider) ?? { curated: [], models: new Map<string, ModelCard>(), families: [] }
  for (const id of strings(raw["curated"]) ?? []) built.curated.push(id)
  const floor = positive(raw["reasoningStallFloorMs"])
  if (floor !== undefined) built.reasoningStallFloorMs = floor // later files override by name
  if (isJsonObject(raw["models"])) {
    for (const [id, held] of Object.entries(raw["models"])) {
      const card = readCard(held)
      if (card === undefined) warn(`model ${provider}/${id}: no readable card — ignored`)
      else built.models.set(id, card) // later files replace by name
    }
  }
  if (Array.isArray(raw["families"])) {
    const fresh: Family[] = []
    for (const held of raw["families"]) {
      if (!isJsonObject(held) || typeof held["match"] !== "string") {
        warn(`provider ${provider}: a family without a match pattern — ignored`)
        continue
      }
      const card = readCard(held["card"])
      if (card === undefined) {
        warn(`provider ${provider}: family ${held["match"]} has no readable card — ignored`)
        continue
      }
      try {
        fresh.push({ match: new RegExp(held["match"]), card })
      } catch {
        warn(`provider ${provider}: family pattern ${held["match"]} does not compile — ignored`)
      }
    }
    built.families = [...fresh, ...built.families] // a later file's families match FIRST
  }
  into.set(provider, built)
}

/** Read one YAML text into provider sheets (several documents may
 * share a provider — they fold in order). Exposed for witnesses; the
 * composition road is `loadCatalogDir`. */
export const readCatalog = (texts: readonly string[], log: Log = SILENT): Catalog => {
  const building = new Map<string, Building>()
  for (const text of texts) {
    let raw: unknown
    try {
      raw = parseYaml(text)
    } catch (cause) {
      log.warn("a catalog sheet does not parse — ignored whole", { cause: cause instanceof Error ? cause.message : String(cause) })
      continue
    }
    foldSheet(raw, building, (note) => log.warn("catalog sheet", { note }))
  }
  return new Map([...building].map(([provider, built]) => [provider, compile(provider, built)]))
}

/** §19.3: the composition's one catalog read — every `*.yaml`/`*.yml`
 * in the directory, lexicographic order (later files override), a
 * missing directory a lawful empty catalog. */
export const loadCatalogDir = async (dir: string, log: Log = SILENT): Promise<Catalog> => {
  let names: string[]
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".yaml") || name.endsWith(".yml")).sort()
  } catch {
    log.warn("no catalog directory — cards degrade to live discovery alone", { dir })
    return new Map()
  }
  const texts = await Promise.all(names.map((name) => readFile(join(dir, name), "utf8")))
  const catalog = readCatalog(texts, log)
  log.info("model catalog sheets", { sheets: names.length, providers: [...catalog.keys()] })
  return catalog
}
