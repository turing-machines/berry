import { canonicalText, isJsonObject, type Json } from "../history/canonical.ts"

/** The part of JSON Schema a tool definition may use. A keyword outside it is refused when the schema is declared,
 * never ignored: a schema that silently checks less than it says is worse than none. */
const ANNOTATIONS = new Set(["title", "description", "default", "examples", "format", "deprecated", "readOnly", "writeOnly", "$comment"])
const TYPES = new Set(["null", "boolean", "integer", "number", "string", "array", "object"])

type Schema = boolean | { readonly [key: string]: Json }

const count = (value: Json | undefined): boolean => value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
const finite = (value: Json | undefined): boolean => value === undefined || (typeof value === "number" && Number.isFinite(value))

/** Why a value is not a schema this machine can check, or undefined when it is. */
export const schemaProblem = (value: Json, path = "#"): string | undefined => {
  if (typeof value === "boolean") return undefined
  if (!isJsonObject(value)) return `${path} is not a schema`
  const sub = (schema: Json, at: string): string | undefined => schemaProblem(schema, `${path}/${at}`)
  const list = (key: string): string | undefined => {
    const items = value[key]
    if (!Array.isArray(items) || items.length === 0) return `${path}/${key} is not a non-empty list of schemas`
    for (const [at, item] of items.entries()) {
      const problem = sub(item, `${key}/${at}`)
      if (problem !== undefined) return problem
    }
    return undefined
  }
  for (const [key, held] of Object.entries(value)) {
    if (ANNOTATIONS.has(key)) continue
    let problem: string | undefined
    switch (key) {
      case "type": {
        const names = Array.isArray(held) ? held : [held]
        if (names.length === 0 || names.some(name => typeof name !== "string" || !TYPES.has(name))) problem = `${path}/type names an unknown type`
        break
      }
      case "enum":
        if (!Array.isArray(held) || held.length === 0) problem = `${path}/enum is not a non-empty list`
        break
      case "const":
        break
      case "properties":
        if (!isJsonObject(held)) problem = `${path}/properties is not an object`
        else for (const [name, schema] of Object.entries(held)) problem ??= sub(schema, `properties/${name}`)
        break
      case "required":
        if (!Array.isArray(held) || held.some(name => typeof name !== "string") || new Set(held).size !== held.length) problem = `${path}/required is not a list of distinct names`
        break
      case "additionalProperties": case "items": case "not":
        problem = sub(held, key)
        break
      case "anyOf": case "oneOf": case "allOf":
        problem = list(key)
        break
      case "minLength": case "maxLength": case "minItems": case "maxItems": case "minProperties": case "maxProperties":
        if (!count(held)) problem = `${path}/${key} is not a non-negative integer`
        break
      case "minimum": case "maximum": case "exclusiveMinimum": case "exclusiveMaximum":
        if (!finite(held)) problem = `${path}/${key} is not a number`
        break
      case "multipleOf":
        if (typeof held !== "number" || !(held > 0)) problem = `${path}/multipleOf is not a positive number`
        break
      case "uniqueItems":
        if (typeof held !== "boolean") problem = `${path}/uniqueItems is not a boolean`
        break
      case "pattern":
        if (typeof held !== "string") problem = `${path}/pattern is not a string`
        else try { new RegExp(held, "u") } catch { problem = `${path}/pattern is not a valid expression` }
        break
      default:
        problem = `${path}/${key} is not supported`
    }
    if (problem !== undefined) return problem
  }
  return undefined
}

const kind = (value: Json): string => {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number"
  return typeof value
}

const same = (left: Json, right: Json): boolean => canonicalText(left) === canonicalText(right)

const pointer = (path: string, key: string | number): string => `${path}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`

/** Checks a value against a schema that `schemaProblem` accepted. Returns every mismatch, each with the path of
 * the value it concerns, so a caller can be told exactly what to correct. */
export const mismatches = (schema: Json, value: Json, path = ""): string[] => {
  if (schema === true) return []
  if (schema === false) return [`${path || "/"}: no value is allowed here`]
  const rules = schema as Exclude<Schema, boolean>
  const errors: string[] = []
  const fail = (reason: string): void => { errors.push(`${path || "/"}: ${reason}`) }
  const actual = kind(value)

  const type = rules["type"]
  if (type !== undefined) {
    const names = (Array.isArray(type) ? type : [type]) as string[]
    if (!names.some(name => name === actual || (name === "number" && actual === "integer"))) {
      fail(`expected ${names.join(" or ")}, found ${actual}`)
      return errors
    }
  }
  if (rules["enum"] !== undefined && !(rules["enum"] as Json[]).some(option => same(option, value))) fail(`expected one of ${canonicalText(rules["enum"])}`)
  if (rules["const"] !== undefined && !same(rules["const"], value)) fail(`expected ${canonicalText(rules["const"])}`)

  if (typeof value === "string") {
    const length = [...value].length
    if (typeof rules["minLength"] === "number" && length < rules["minLength"]) fail(`shorter than ${rules["minLength"]} characters`)
    if (typeof rules["maxLength"] === "number" && length > rules["maxLength"]) fail(`longer than ${rules["maxLength"]} characters`)
    if (typeof rules["pattern"] === "string" && !new RegExp(rules["pattern"], "u").test(value)) fail(`does not match ${rules["pattern"]}`)
  }
  if (typeof value === "number") {
    if (typeof rules["minimum"] === "number" && value < rules["minimum"]) fail(`less than ${rules["minimum"]}`)
    if (typeof rules["maximum"] === "number" && value > rules["maximum"]) fail(`greater than ${rules["maximum"]}`)
    if (typeof rules["exclusiveMinimum"] === "number" && value <= rules["exclusiveMinimum"]) fail(`not greater than ${rules["exclusiveMinimum"]}`)
    if (typeof rules["exclusiveMaximum"] === "number" && value >= rules["exclusiveMaximum"]) fail(`not less than ${rules["exclusiveMaximum"]}`)
    // Binary fractions make 0.3 / 0.1 fall just short of 3, so a quotient within rounding counts as whole.
    const quotient = typeof rules["multipleOf"] === "number" ? value / rules["multipleOf"] : 0
    if (typeof rules["multipleOf"] === "number" && Math.abs(quotient - Math.round(quotient)) > 1e-9 * Math.max(1, Math.abs(quotient))) fail(`not a multiple of ${rules["multipleOf"]}`)
  }
  if (Array.isArray(value)) {
    if (typeof rules["minItems"] === "number" && value.length < rules["minItems"]) fail(`fewer than ${rules["minItems"]} items`)
    if (typeof rules["maxItems"] === "number" && value.length > rules["maxItems"]) fail(`more than ${rules["maxItems"]} items`)
    if (rules["uniqueItems"] === true && new Set(value.map(item => canonicalText(item))).size !== value.length) fail("items repeat")
    if (rules["items"] !== undefined) value.forEach((item, at) => errors.push(...mismatches(rules["items"]!, item, pointer(path, at))))
  }
  if (isJsonObject(value)) {
    const keys = Object.keys(value)
    if (typeof rules["minProperties"] === "number" && keys.length < rules["minProperties"]) fail(`fewer than ${rules["minProperties"]} properties`)
    if (typeof rules["maxProperties"] === "number" && keys.length > rules["maxProperties"]) fail(`more than ${rules["maxProperties"]} properties`)
    for (const name of (rules["required"] as string[] | undefined) ?? []) if (!(name in value)) fail(`lacks required property ${name}`)
    const properties = (rules["properties"] as { readonly [name: string]: Json } | undefined) ?? {}
    for (const key of keys) {
      const declared = properties[key]
      if (declared !== undefined) errors.push(...mismatches(declared, value[key]!, pointer(path, key)))
      else if (rules["additionalProperties"] !== undefined) errors.push(...mismatches(rules["additionalProperties"], value[key]!, pointer(path, key)))
    }
  }

  const passing = (key: string): number => (rules[key] as Json[]).filter(option => mismatches(option, value, path).length === 0).length
  if (rules["allOf"] !== undefined) for (const part of rules["allOf"] as Json[]) errors.push(...mismatches(part, value, path))
  if (rules["anyOf"] !== undefined && passing("anyOf") === 0) fail("matches none of the allowed shapes")
  if (rules["oneOf"] !== undefined && passing("oneOf") !== 1) fail("does not match exactly one of the allowed shapes")
  if (rules["not"] !== undefined && mismatches(rules["not"], value, path).length === 0) fail("matches a forbidden shape")
  return errors
}
