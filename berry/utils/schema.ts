import { isJsonObject, jsonText, type Json } from "./json.ts"

/** The portable schema subset used by machine contracts. Unsupported constraints
 * fail at definition time rather than being silently ignored at admission. */
const annotations = new Set(["title", "description", "default", "examples", "$comment"])
const scalars = new Set(["type", "enum", "const", "required", "additionalProperties", "minItems", "maxItems", "uniqueItems", "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minProperties", "maxProperties"])
const types = new Set(["object", "array", "string", "integer", "number", "boolean", "null"])

export const schemaDefinition = (schema: Json, path = "schema", depth = 0): void => {
  if (depth > 64) throw new Error(`${path}: schema nesting exceeds 64`)
  if (typeof schema === "boolean") return
  if (!isJsonObject(schema)) throw new Error(`${path}: schema must be an object or boolean`)
  for (const [key, value] of Object.entries(schema)) {
    if (annotations.has(key)) continue
    if (key === "properties") {
      if (!isJsonObject(value)) throw new Error(`${path}.properties must be an object`)
      for (const [name, child] of Object.entries(value)) schemaDefinition(child, `${path}.${name}`, depth + 1)
    } else if (["items", "not", "additionalProperties"].includes(key)) schemaDefinition(value, `${path}.${key}`, depth + 1)
    else if (["anyOf", "oneOf", "allOf"].includes(key)) {
      if (!Array.isArray(value) || !value.length) throw new Error(`${path}.${key} must be a nonempty array`)
      value.forEach((child, index) => schemaDefinition(child, `${path}.${key}[${index}]`, depth + 1))
    } else if (!scalars.has(key)) throw new Error(`${path}: unsupported schema constraint ${key}`)
    else if (key === "type" && !(typeof value === "string" ? types.has(value) : Array.isArray(value) && value.length && value.every(item => typeof item === "string" && types.has(item)))) throw new Error(`${path}.type is invalid`)
    else if (key === "required" && (!Array.isArray(value) || value.some(item => typeof item !== "string") || new Set(value).size !== value.length)) throw new Error(`${path}.required must contain unique field names`)
    else if (key === "enum" && (!Array.isArray(value) || !value.length)) throw new Error(`${path}.enum must be nonempty`)
    else if (key === "pattern") {
      if (typeof value !== "string") throw new Error(`${path}.pattern must be a string`)
      new RegExp(value, "u")
    } else if (key === "uniqueItems" && typeof value !== "boolean") throw new Error(`${path}.uniqueItems must be boolean`)
    else if (/^(min|max)(Items|Length|Properties)$/.test(key) && (!Number.isSafeInteger(value) || (value as number) < 0)) throw new Error(`${path}.${key} must be a nonnegative integer`)
    else if (["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"].includes(key) && (typeof value !== "number" || !Number.isFinite(value))) throw new Error(`${path}.${key} must be finite`)
  }
}

/** A value with the defaults its schema states: a field the schema requires and gives a default, absent from the
 * value, stands with that default, at any depth of objects the value holds. A schema that says both "required" and
 * "default" has said what the field is when nobody names it (schemas generated from code list a defaulted field as
 * required: a connection's browser_take_screenshot requires `scale` and defaults it to "css", and a model that read
 * the default wrote {}). Nothing else is filled: an optional field stays absent, a required field without a default
 * stays missing for the validation to name. */
export const withSchemaDefaults = (value: Json, schema: Json, depth = 0): Json => {
  if (depth > 64 || !isJsonObject(schema) || !isJsonObject(value)) return value
  const properties = isJsonObject(schema.properties) ? schema.properties : {}
  const filled: Record<string, Json> = {}
  for (const [key, item] of Object.entries(value)) filled[key] = Object.hasOwn(properties, key) ? withSchemaDefaults(item, properties[key]!, depth + 1) : item
  if (Array.isArray(schema.required)) for (const key of schema.required) {
    if (typeof key !== "string" || Object.hasOwn(filled, key)) continue
    const property = properties[key]
    if (isJsonObject(property) && property.default !== undefined) filled[key] = property.default
  }
  return filled
}

export const validateSchema = (value: Json, schema: Json, path = "value", depth = 0): void => {
  if (depth > 64) throw new Error(`${path}: value nesting exceeds 64`)
  if (schema === true) return
  if (schema === false) throw new Error(`${path} is not allowed`)
  if (!isJsonObject(schema)) throw new Error("invalid schema")
  const fail = (reason: string): never => { throw new Error(`${path}: ${reason}`) }
  const accepts = (child: Json): boolean => { try { validateSchema(value, child, path, depth + 1); return true } catch { return false } }
  if (schema.type !== undefined) {
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value
    const expected = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!expected.some(type => type === actual || type === "integer" && typeof value === "number" && Number.isSafeInteger(value))) fail(`expected ${expected.join(" or ")}, received ${actual}`)
  }
  if (schema.const !== undefined && jsonText(value) !== jsonText(schema.const)) fail("does not match const")
  if (Array.isArray(schema.enum) && !schema.enum.some(item => jsonText(item) === jsonText(value))) fail(`expected one of ${jsonText(schema.enum)}`)
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some(accepts)) fail("does not match anyOf")
  if (Array.isArray(schema.oneOf) && schema.oneOf.filter(accepts).length !== 1) fail("does not match exactly one alternative")
  if (Array.isArray(schema.allOf)) for (const child of schema.allOf) validateSchema(value, child, path, depth + 1)
  if (schema.not !== undefined && accepts(schema.not)) fail("matches forbidden schema")
  const bounds = (n: number, min: string, max: string): void => {
    if (typeof schema[min] === "number" && n < schema[min]) fail(`below ${min} ${schema[min]}`)
    if (typeof schema[max] === "number" && n > schema[max]) fail(`above ${max} ${schema[max]}`)
  }
  if (typeof value === "string") {
    bounds([...value].length, "minLength", "maxLength")
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) fail(`does not match ${schema.pattern}`)
  } else if (typeof value === "number") {
    bounds(value, "minimum", "maximum")
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) fail("below exclusiveMinimum")
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) fail("above exclusiveMaximum")
  } else if (Array.isArray(value)) {
    bounds(value.length, "minItems", "maxItems")
    if (schema.uniqueItems === true && new Set(value.map(jsonText)).size !== value.length) fail("items must be unique")
    if (schema.items !== undefined) value.forEach((item, index) => validateSchema(item, schema.items!, `${path}[${index}]`, depth + 1))
  } else if (isJsonObject(value)) {
    bounds(Object.keys(value).length, "minProperties", "maxProperties")
    if (Array.isArray(schema.required)) for (const key of schema.required) if (typeof key === "string" && !Object.hasOwn(value, key)) fail(`missing required field ${key}`)
    const properties = isJsonObject(schema.properties) ? schema.properties : {}
    for (const [key, item] of Object.entries(value)) {
      const child = Object.hasOwn(properties, key) ? properties[key] : schema.additionalProperties
      // A field the schema does not take is refused with what it does take, read from the schema itself: the next
      // generation acts on "it takes no fields, pass {}" or on the list, where "is not allowed" left it guessing
      // (living model 2026-09-19: skills that take nothing were called with `request` and `command`, a generation
      // lost each time).
      if (child === false && !Object.hasOwn(properties, key)) {
        const taken = Object.keys(properties)
        fail(`${key} is not a field here; ${taken.length === 0 ? "this takes no fields: pass {}" : `the fields are ${taken.join(", ")}`}`)
      }
      if (child !== undefined) validateSchema(item, child, `${path}.${key}`, depth + 1)
    }
  }
}
