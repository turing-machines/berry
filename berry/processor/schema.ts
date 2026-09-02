import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "./port.ts"

const codec = new CanonicalCodec()

const same = (left: Json, right: Json): boolean => codec.stringify(left) === codec.stringify(right)

const kindOf = (value: Json): "null" | "boolean" | "number" | "string" | "array" | "object" => {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "object") return "object"
  if (typeof value === "boolean") return "boolean"
  if (typeof value === "number") return "number"
  return "string"
}

const record = (value: Json): Readonly<Record<string, Json>> | undefined =>
  CanonicalCodec.isRecord(value) ? value : undefined

/** An object schema's property table; absent or malformed reads as empty. */
const propertiesOf = (schema: Readonly<Record<string, Json>> | undefined): Readonly<Record<string, Json>> =>
  record(schema?.["properties"] ?? {}) ?? {}

const valid = (schema: Json, value: Json): boolean => {
  try {
    assertValue(schema, value)
    return true
  } catch {
    return false
  }
}

const assertedTypes = (schema: Readonly<Record<string, Json>>): readonly string[] => {
  const held = schema["type"]
  if (typeof held === "string") return [held]
  if (Array.isArray(held) && held.every((item) => typeof item === "string")) return held as readonly string[]
  return []
}

const assertValue = (schema: Json, value: Json, path = "$args"): void => {
  if (schema === true) return
  if (schema === false) throw new Error(`${path} is forbidden by its schema`)
  const held = record(schema)
  if (held === undefined) throw new Error(`${path} has an invalid schema`)

  const constant = held["const"]
  if (constant !== undefined && !same(value, constant)) throw new Error(`${path} must equal ${codec.stringify(constant)}`)
  const enumeration = held["enum"]
  if (Array.isArray(enumeration) && !enumeration.some((item) => same(value, item))) throw new Error(`${path} is not one of its declared values`)

  const anyOf = held["anyOf"]
  if (Array.isArray(anyOf) && !anyOf.some((branch) => valid(branch, value))) throw new Error(`${path} does not match any declared form`)
  const oneOf = held["oneOf"]
  if (Array.isArray(oneOf) && oneOf.filter((branch) => valid(branch, value)).length !== 1) throw new Error(`${path} does not match exactly one declared form`)

  const types = assertedTypes(held)
  if (types.length > 0) {
    const actual = kindOf(value)
    const accepted = types.some((type) => type === actual || (type === "integer" && actual === "number" && Number.isSafeInteger(value)))
    if (!accepted) throw new Error(`${path} must be ${types.join(" or ")}`)
  }

  if (Array.isArray(value)) {
    const minimum = held["minItems"]
    const maximum = held["maxItems"]
    if (typeof minimum === "number" && value.length < minimum) throw new Error(`${path} has fewer than ${minimum} items`)
    if (typeof maximum === "number" && value.length > maximum) throw new Error(`${path} has more than ${maximum} items`)
    const items = held["items"]
    if (items !== undefined) for (const [at, item] of value.entries()) assertValue(items, item, `${path}[${at}]`)
  }

  if (typeof value === "string") {
    const minimum = held["minLength"]
    const maximum = held["maxLength"]
    if (typeof minimum === "number" && [...value].length < minimum) throw new Error(`${path} has fewer than ${minimum} characters`)
    if (typeof maximum === "number" && [...value].length > maximum) throw new Error(`${path} has more than ${maximum} characters`)
  }

  if (CanonicalCodec.isRecord(value)) {
    const properties = propertiesOf(held)
    const required = held["required"]
    if (Array.isArray(required)) for (const key of required) {
      if (typeof key === "string" && !Object.hasOwn(value, key)) throw new Error(`${path}.${key} is required`)
    }
    for (const [key, item] of Object.entries(value)) {
      const property = properties[key]
      if (property !== undefined) {
        assertValue(property, item, `${path}.${key}`)
        continue
      }
      const additional = held["additionalProperties"]
      if (additional === false) throw new Error(`${path}.${key} is not declared`)
      if (additional !== undefined && additional !== true) assertValue(additional, item, `${path}.${key}`)
    }
  }

  if (typeof value === "number") {
    const minimum = held["minimum"]
    const maximum = held["maximum"]
    if (typeof minimum === "number" && value < minimum) throw new Error(`${path} must be at least ${minimum}`)
    if (typeof maximum === "number" && value > maximum) throw new Error(`${path} must be at most ${maximum}`)
  }
}

const parsed = (value: string): Json | undefined => {
  try {
    return JSON.parse(value) as Json
  } catch {
    return undefined
  }
}

const scalar = (value: Json): Json => {
  if (Array.isArray(value) && value.length === 1) return value[0] as Json
  if (CanonicalCodec.isRecord(value) && Object.keys(value).length === 1) return Object.values(value)[0] as Json
  return value
}

const asType = (type: string, value: Json, schema: Readonly<Record<string, Json>>): Json => {
  switch (type) {
    case "null":
      return typeof value === "string" && value.trim().toLowerCase() === "null" ? null : value
    case "boolean": {
      const held = scalar(value)
      if (typeof held === "boolean") return held
      if (typeof held === "number") return held !== 0
      if (typeof held !== "string") return value
      switch (held.trim().toLowerCase()) {
        case "true": case "1": case "yes": case "on": return true
        case "false": case "0": case "no": case "off": case "": return false
        default: return value
      }
    }
    case "number":
    case "integer": {
      const held = scalar(value)
      let number: number | undefined
      if (typeof held === "number") number = held
      else if (typeof held === "boolean") number = held ? 1 : 0
      else if (held === null) number = 0
      else if (typeof held === "string" && held.trim() !== "") number = Number(held.trim())
      if (number === undefined || !Number.isFinite(number)) return value
      if (type === "integer" && !Number.isSafeInteger(number)) return value
      return number
    }
    case "string":
      if (typeof value === "string") return value
      if (value === null) return "null"
      if (typeof value === "number" || typeof value === "boolean") return String(value)
      return codec.stringify(value)
    case "array": {
      let source: readonly Json[]
      if (Array.isArray(value)) source = value
      else {
        const decoded = typeof value === "string" ? parsed(value) : undefined
        source = Array.isArray(decoded) ? decoded : [value]
      }
      const items = schema["items"]
      return items === undefined ? [...source] : source.map((item) => normalizeValue(items, item))
    }
    case "object": {
      let source: Readonly<Record<string, Json>> | undefined = record(value)
      if (source === undefined && typeof value === "string") source = record(parsed(value) ?? null)
      const properties = propertiesOf(schema)
      if (source === undefined && Object.keys(properties).length === 1) source = { [Object.keys(properties)[0] as string]: value }
      if (source === undefined) return value
      return Object.fromEntries(Object.entries(source).map(([key, item]) => [key, properties[key] === undefined ? item : normalizeValue(properties[key] as Json, item)]))
    }
    default:
      return value
  }
}

const normalizeValue = (schema: Json, value: Json): Json => {
  if (valid(schema, value)) return value
  const held = record(schema)
  if (held === undefined) return value

  const constant = held["const"]
  if (constant !== undefined) {
    const candidate = asType(kindOf(constant), value, held)
    if (same(candidate, constant)) return candidate
  }
  const enumeration = held["enum"]
  if (Array.isArray(enumeration)) for (const member of enumeration) {
    const candidate = asType(kindOf(member), value, held)
    if (same(candidate, member)) return candidate
  }

  for (const keyword of ["anyOf", "oneOf"] as const) {
    const alternatives = held[keyword]
    if (!Array.isArray(alternatives)) continue
    for (const alternative of alternatives) {
      const candidate = normalizeValue(alternative, value)
      if (valid(alternative, candidate)) return candidate
    }
  }

  const types = assertedTypes(held)
  for (const type of types) {
    const candidate = asType(type, value, held)
    if (valid(schema, candidate)) return candidate
    if (kindOf(candidate) === (type === "integer" ? "number" : type)) return candidate
  }

  if (CanonicalCodec.isRecord(value)) {
    const properties = propertiesOf(held)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, properties[key] === undefined ? item : normalizeValue(properties[key] as Json, item)]))
  }
  if (Array.isArray(value) && held["items"] !== undefined) return value.map((item) => normalizeValue(held["items"] as Json, item))
  return value
}

const combinations = (values: readonly string[], count: number, at = 0, prefix: readonly string[] = []): readonly (readonly string[])[] => {
  if (prefix.length === count) return [prefix]
  const out: (readonly string[])[] = []
  for (let index = at; index <= values.length - (count - prefix.length); index += 1) {
    out.push(...combinations(values, count, index + 1, [...prefix, values[index] as string]))
  }
  return out
}

/** The schema is the only grammar owner. Exact values win. If a degraded
 * model packs later typed fields into an array-valued field, the remaining
 * schema-derived candidates are tried only after the exact reading fails its
 * semantic checks; no tool name or positional signature lives here. */
export const argumentCandidates = (definition: ToolDefinition, args: Json): readonly Json[] => {
  const normalized = normalizeValue(definition.parameters, args)
  const out: Json[] = [normalized]
  const schema = record(definition.parameters)
  const source = record(normalized)
  const properties = propertiesOf(schema)
  if (source === undefined) return out

  const keys = Object.keys(properties)
  for (const [field, value] of Object.entries(source)) {
    if (!Array.isArray(value) || value.length < 2 || properties[field] === undefined) continue
    const available = keys.filter((key) => key !== field && !Object.hasOwn(source, key))
    for (let count = Math.min(value.length - 1, available.length); count > 0; count -= 1) {
      const prefix = value.slice(0, value.length - count)
      const tail = value.slice(value.length - count)
      for (const targets of combinations(available, count)) {
        const candidate: Record<string, Json> = { ...source, [field]: prefix }
        for (const [at, target] of targets.entries()) candidate[target as string] = tail[at] as Json
        const coerced = normalizeValue(definition.parameters, candidate)
        if (!valid(definition.parameters, coerced)) continue
        if (!out.some((held) => same(held, coerced))) out.push(coerced)
      }
    }
  }
  return out
}

export const assertArgumentKeys = (definition: ToolDefinition, args: Json): void => {
  if (!CanonicalCodec.isRecord(args)) throw new Error(`${definition.name} arguments must be an object`)
  const schema = record(definition.parameters)
  const properties = propertiesOf(schema)
  if (schema?.["additionalProperties"] === false) {
    const foreign = Object.keys(args).find((key) => properties[key] === undefined)
    if (foreign !== undefined) throw new Error(`${definition.name} does not take "${foreign}" — its arguments are exactly ${Object.keys(properties).join(", ")}`)
  }
}

export const assertArguments = (definition: ToolDefinition, args: Json): void => {
  assertArgumentKeys(definition, args)
  try {
    assertValue(definition.parameters, args)
  } catch (error) {
    throw new Error(`${definition.name}: ${error instanceof Error ? error.message : "arguments do not match the schema"}`, { cause: error })
  }
}
