import type { JsonValue } from "../core/json.ts"
import { isJsonObject, jsonTypeOf } from "../core/json.ts"

/**
 * §17 Priors 2 over a user tool descriptor's input schema: a live tape
 * bound `required: {"item": "query"}` and `additionalProperties:
 * "false"`, the write blessed the garbage verbatim and projection
 * carried it to the provider on every later pass. The enumerated
 * readings restore the one meaning the model wrote in the wrong carrier
 * type; a defect is what no reading disambiguates — the write door
 * refuses it (§14.5), the projection door omits the tool with its
 * teaching notice.
 */
export type SchemaDefect = Readonly<{ path: string; observed: string }>

export type SchemaReading = Readonly<{
  schema: JsonValue
  readings: readonly string[]
  defects: readonly SchemaDefect[]
}>

export const readToolInputSchema = (schema: JsonValue, path = "$.value.input"): SchemaReading => {
  const readings: string[] = []
  const defects: SchemaDefect[] = []
  const normalized = walkSchema(schema, path, readings, defects)
  return { schema: normalized, readings, defects }
}

const isStringArray = (value: JsonValue): value is readonly string[] =>
  Array.isArray(value) && value.every((member) => typeof member === "string")

const walkSchema = (node: JsonValue, path: string, readings: string[], defects: SchemaDefect[]): JsonValue => {
  if (!isJsonObject(node)) {
    defects.push({ path, observed: jsonTypeOf(node) })
    return node
  }
  const out: { [key: string]: JsonValue } = { ...node }
  if (out["required"] !== undefined) {
    out["required"] = readRequired(out["required"] as JsonValue, `${path}.required`, readings, defects)
  }
  if (out["additionalProperties"] !== undefined) {
    out["additionalProperties"] = readBooleanOrSchema(
      out["additionalProperties"] as JsonValue,
      `${path}.additionalProperties`,
      readings,
      defects,
    )
  }
  if (out["properties"] !== undefined) {
    const properties = out["properties"] as JsonValue
    if (isJsonObject(properties)) {
      const walked: { [key: string]: JsonValue } = {}
      for (const [name, value] of Object.entries(properties)) {
        walked[name] = walkSchema(value as JsonValue, `${path}.properties.${name}`, readings, defects)
      }
      out["properties"] = walked
    } else {
      defects.push({ path: `${path}.properties`, observed: jsonTypeOf(properties) })
    }
  }
  if (out["items"] !== undefined) {
    const items = out["items"] as JsonValue
    if (Array.isArray(items)) {
      out["items"] = items.map((member, i) => walkSchema(member as JsonValue, `${path}.items[${i}]`, readings, defects))
    } else {
      out["items"] = walkSchema(items, `${path}.items`, readings, defects)
    }
  }
  if (out["type"] !== undefined) {
    const type = out["type"] as JsonValue
    if (typeof type !== "string" && !isStringArray(type)) {
      defects.push({ path: `${path}.type`, observed: jsonTypeOf(type) })
    }
  }
  return out
}

/** `required` carries property names: an array stands; a bare string
 * wraps; an object reads as the array of its string values — the tape's
 * `{"item": "query"}` meant `["query"]` and nothing else. */
const readRequired = (value: JsonValue, path: string, readings: string[], defects: SchemaDefect[]): JsonValue => {
  if (isStringArray(value)) return value
  if (typeof value === "string") {
    readings.push("schema_required_string_wrapped")
    return [value]
  }
  if (isJsonObject(value)) {
    const entries = Object.entries(value)
    const values = entries.map(([, v]) => v)
    // §17 Priors 2 (a live tape): required arrived as {"query": ""} — the
    // NAMES in the keys, the values empty husks. Keys-as-names reads
    // when every value is empty; values-as-names reads when every value
    // is a non-empty string ({"item": "query"}).
    if (entries.length > 0 && values.every((member) => member === "")) {
      readings.push("schema_required_keys_read")
      return entries.map(([name]) => name) as JsonValue
    }
    if (values.length > 0 && values.every((member) => typeof member === "string" && member.length > 0)) {
      readings.push("schema_required_values_read")
      return values as JsonValue
    }
  }
  defects.push({ path, observed: jsonTypeOf(value) })
  return value
}

/** A boolean position spelled `"true"`/`"false"` reads as the boolean;
 * an object is a schema of its own and walks. */
const readBooleanOrSchema = (value: JsonValue, path: string, readings: string[], defects: SchemaDefect[]): JsonValue => {
  if (typeof value === "boolean") return value
  if (value === "true" || value === "false") {
    readings.push("schema_boolean_string_read")
    return value === "true"
  }
  if (isJsonObject(value)) return walkSchema(value, path, readings, defects)
  defects.push({ path, observed: jsonTypeOf(value) })
  return value
}

/** §14.5: the mend every schema refusal and notice carries. */
export const SCHEMA_MEND =
  "the descriptor's input is a JSON-Schema object: required is an array of property names, additionalProperties is a boolean or a schema; fix the named paths and re-store"
