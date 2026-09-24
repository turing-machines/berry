import { isJsonObject, type Json } from "../history/canonical.ts"
import { amounts, type Amounts } from "../runner/budget.ts"
import { MODEL_CLASSES } from "../components/endpoint.ts"
import { parseYaml } from "./yaml.ts"

type Fields = { readonly [key: string]: Json }

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

const mapping = (value: Json | undefined, where: string, allowed: readonly string[], required: readonly string[] = []): Fields => {
  if (!isJsonObject(value)) throw new Error(`${where} is not a mapping`)
  const unknown = Object.keys(value).find(key => !allowed.includes(key))
  if (unknown !== undefined) throw new Error(`${where} has unknown field ${unknown}`)
  const missing = required.find(key => !(key in value))
  if (missing !== undefined) throw new Error(`${where} lacks ${missing}`)
  return value
}

const name = (value: Json | undefined, where: string): string => {
  if (typeof value !== "string" || !NAME.test(value)) throw new Error(`${where} is not a name of lowercase letters, digits, _ and -`)
  return value
}

const names = (value: Json | undefined, where: string): readonly string[] => {
  if (!Array.isArray(value)) throw new Error(`${where} is not a list of names`)
  const list = value.map((item, at) => name(item, `${where} ${at + 1}`))
  if (new Set(list).size !== list.length) throw new Error(`${where} names one thing twice`)
  return list
}

/** A model the assembly binds under a label: its class, the provider that serves it, the exact wire id, and the
 * provider's own settings, which its adapter checks as strictly. */
export type ModelDeclaration = Readonly<{ class: string; provider: string; wire: string; settings: Fields }>

/** The declaration of one concrete machine: its models by label, its bundles, the routine a root session runs,
 * and that session's budget. */
export type Assembly = Readonly<{
  name: string
  models: ReadonlyMap<string, ModelDeclaration>
  bundles: readonly string[]
  root: string
  budget: Amounts
}>

export const parseAssembly = (text: string, where = "assembly.yaml"): Assembly => {
  const fields = mapping(parseYaml(text), where, ["name", "models", "bundles", "root", "budget"], ["name", "models", "bundles", "root"])
  const models = mapping(fields["models"], `${where}: models`, Object.keys(isJsonObject(fields["models"]) ? fields["models"] : {}))
  return {
    name: name(fields["name"], `${where}: name`),
    models: new Map(Object.entries(models).map(([label, value]) => {
      const model = mapping(value, `${where}: model ${label}`, Object.keys(isJsonObject(value) ? value : {}), ["class", "provider", "wire"])
      const { class: kind, provider, wire, ...settings } = model
      if (typeof kind !== "string" || !MODEL_CLASSES.includes(kind)) throw new Error(`${where}: model ${label} class is not a model class`)
      if (typeof wire !== "string" || wire.length === 0) throw new Error(`${where}: model ${label} wire is not text`)
      return [name(label, `${where}: model label ${label}`), { class: kind, provider: name(provider, `${where}: model ${label} provider`), wire, settings }]
    })),
    bundles: names(fields["bundles"], `${where}: bundles`),
    root: name(fields["root"], `${where}: root`),
    budget: amounts(fields["budget"] ?? {}, `${where}: budget`),
  }
}

/** A bundle's manifest: a frontmatter between `---` lines naming and describing it, then free text. */
export type Bundle = Readonly<{ name: string; description: string }>

export const parseBundle = (source: string, where = "bundle.md"): Bundle => {
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source.replace(/\r\n/g, "\n"))
  if (match === null) throw new Error(`${where} does not begin with a frontmatter between --- lines`)
  const fields = mapping(parseYaml(match[1]!), where, ["name", "description"], ["name", "description"])
  if (typeof fields["description"] !== "string" || fields["description"].trim() === "") throw new Error(`${where}: description is not text`)
  return { name: name(fields["name"], `${where}: name`), description: fields["description"] }
}
