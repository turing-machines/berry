import type { JsonValue } from "../core/json.ts"
import { isJsonObject, jsonTypeOf } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"

/**
 * §14.4/§17 Priors 3: the machine holds every declared input schema —
 * a call whose object input misses a declared-required field or
 * mistypes a declared one is answered from the declaration itself,
 * pointedly, before any engine runs. The fault confirms the fields
 * that DID arrive, names only the defective ones and states each one's
 * declared type and meaning — one grammar for every tool. Charity
 * stays total where the schema is silent: a non-object input is
 * shorthand the implementation reads, an undeclared extra field never
 * blocks, an unknown type name never blocks.
 */
export const pointedInputFault = (tool: string, input: JsonValue, schema: JsonValue): Fault | undefined => {
  if (!isJsonObject(schema) || !isJsonObject(input)) return undefined
  const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {}
  const required = Array.isArray(schema["required"])
    ? schema["required"].filter((name): name is string => typeof name === "string")
    : []

  const missing: { [name: string]: string } = {}
  for (const name of required) {
    if (input[name] === undefined) missing[name] = declared(properties[name] as JsonValue)
  }
  const mistyped: { [name: string]: string } = {}
  for (const [name, value] of Object.entries(input)) {
    const property = properties[name]
    if (!isJsonObject(property)) continue
    const types = typeNames(property["type"] as JsonValue)
    if (types.length === 0) continue
    if (!types.some((t) => matches(t, value as JsonValue))) {
      mistyped[name] = `expected ${types.join("|")}, got ${jsonTypeOf(value as JsonValue)}`
    }
  }
  if (Object.keys(missing).length === 0 && Object.keys(mistyped).length === 0) return undefined
  return {
    code: "tool_input_invalid",
    detail: {
      tool,
      received: Object.keys(input),
      ...(Object.keys(missing).length > 0 ? { missing } : {}),
      ...(Object.keys(mistyped).length > 0 ? { mistyped } : {}),
      mend: "re-send the call with the named fields supplied in their declared types",
    },
  }
}

/**
 * §17 Priors 2: the one-edit prior — a lone value in a declared-array
 * position IS the one-element list. The reading fires only where the
 * plain reading would refuse: the value matches no declared type
 * directly, "array" is among the declared types, and the value reads
 * as one item of that array (when the items type is declared; an
 * undeclared items type stays charitable). What no reading
 * disambiguates — null, or a value that is no lawful item — passes
 * through untouched for the pointed fault to name. A live model sent
 * edit_file its one edit as a bare object and lost a pass to a
 * refusal its own prior could never predict. Admission stores the
 * healed form: the record keeps the canonical shape (§17 Priors 1),
 * exactly as it already canonicalizes the tool name.
 */
export const readDeclaredInput = (input: JsonValue, schema: JsonValue): JsonValue => {
  if (!isJsonObject(schema) || !isJsonObject(input)) return input
  const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {}
  let healed: { [name: string]: JsonValue } | undefined
  for (const [name, value] of Object.entries(input)) {
    const property = properties[name]
    if (!isJsonObject(property)) continue
    const types = typeNames(property["type"] as JsonValue)
    if (types.length === 0 || types.some((t) => matches(t, value as JsonValue))) continue
    if (!types.includes("array") || value === null) continue
    const items = isJsonObject(property["items"]) ? typeNames(property["items"]["type"] as JsonValue) : []
    if (items.length > 0 && !items.some((t) => matches(t, value as JsonValue))) continue
    healed = healed ?? { ...input }
    healed[name] = [value as JsonValue]
  }
  return healed ?? input
}

/** The field's own declaration is the hint: its type and description. */
const declared = (property: JsonValue): string => {
  if (!isJsonObject(property)) return "declared required"
  const types = typeNames(property["type"] as JsonValue)
  const description = typeof property["description"] === "string" ? property["description"] : undefined
  const parts = [...(types.length > 0 ? [types.join("|")] : []), ...(description === undefined ? [] : [description])]
  return parts.length > 0 ? parts.join(" — ") : "declared required"
}

const typeNames = (type: JsonValue): readonly string[] => {
  if (typeof type === "string") return [type]
  if (Array.isArray(type)) return type.filter((t): t is string => typeof t === "string")
  return []
}

const matches = (declaredType: string, value: JsonValue): boolean => {
  switch (declaredType) {
    case "string":
      return typeof value === "string"
    case "number":
      return typeof value === "number"
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "boolean":
      return typeof value === "boolean"
    case "array":
      return Array.isArray(value)
    case "object":
      return isJsonObject(value)
    case "null":
      return value === null
    default:
      return true // an unknown type name never blocks
  }
}
