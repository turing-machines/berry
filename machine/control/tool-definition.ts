import { isObject } from '../../utils/object.ts'
import { encode, type Json } from '../memory/value.ts'
import {documentValidator, schemaDocument} from './schema-document.ts'
export {schemaDocument} from './schema-document.ts'

export type Schema = Readonly<{
  // An independent JSON Schema document, encoded as text so foreign $ref values
  // never become edges in the machine's retained content graph. type records its
  // root shape for callers; every original keyword is validated and forwarded.
  document?: string
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array' | 'object'
  description?: string
  const?: Json
  enum?: readonly Json[]
  oneOf?: readonly Schema[]
  properties?: Readonly<Record<string, Schema>>
  required?: readonly string[]
  additionalProperties?: boolean
  items?: Schema
  minItems?: number
  maxItems?: number
  minimum?: number
  maximum?: number
}>

export type ToolDefinition = Readonly<{
  name: string
  title?: string
  // Context-bound callbacks are inspectable but are not ordinary permission
  // suggestions. Their owner still validates the accepted context on invocation.
  visibility?: 'contextual'
  description: string
  // Omitted: absent input or any JSON value. Declared: a matching value is required.
  input?: Schema
  // Successful results are always JSON; only an explicit schema narrows them.
  output?: Schema
}>

// Invalid invocation parameters are rejected before work is admitted. Keep
// them distinguishable from storage failures with an uncertain acceptance.
export class InvalidParams extends Error {}

export const definitionFields = Object.freeze(['name', 'title', 'visibility', 'description', 'input', 'output'])
export const schemaTypes = Object.freeze(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'] as const)
export function schemaKeywords(type?: Schema['type']): readonly string[] {
  return ['type', 'description', 'const', 'enum', 'oneOf', ...(type === 'object'
    ? ['properties', 'required', 'additionalProperties'] : type === 'array' ? ['items', 'minItems', 'maxItems']
      : type === 'number' || type === 'integer' ? ['minimum', 'maximum'] : [])]
}

// Validation is a pure function of the canonical definition, and every wake of
// a machine presents its artifact's same definitions again. Accepted encodings
// are remembered per process, bounded by their total size.
const accepted = new Set<string>()
let acceptedChars = 0
export function validateDefinition(definition: ToolDefinition): void {
  const canonical = encode(definition)
  if (accepted.has(canonical)) return
  if (typeof definition.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(definition.name)) {
    throw new Error('Tool name must contain 1–128 letters, digits, underscores, dots or hyphens')
  }
  if (typeof definition.description !== 'string') throw new Error('Tool description is required and must be a string')
  if (definition.title !== undefined && (typeof definition.title !== 'string' || !definition.title.trim() || definition.title.length > 256)) throw new Error('Tool title must contain 1–256 characters')
  if (definition.visibility !== undefined && definition.visibility !== 'contextual') throw new Error('Tool visibility must be contextual when declared')
  if (Object.keys(definition).some(key => !definitionFields.includes(key))) {
    throw new Error(`Unsupported tool definition field: ${Object.keys(definition).filter(key => !definitionFields.includes(key)).join(', ')}. Allowed fields: ${definitionFields.join(', ')}.`)
  }
  if (definition.input !== undefined) validateSchema(definition.input, '$.input')
  if (definition.output !== undefined) validateSchema(definition.output, '$.output')
  if (acceptedChars + canonical.length > 8 * 1048576) {accepted.clear(); acceptedChars = 0}
  accepted.add(canonical); acceptedChars += canonical.length
}

export function validateSchema(schema: Schema, path = '$', depth = 0): void {
  if (depth > 64) throw new Error(`${path}: Schema exceeds 64 levels`)
  if (!isObject(schema)) throw new Error(`${path}: Unsupported schema type: a schema is an object`)
  if (schema.document !== undefined) {
    if (Object.keys(schema).some(key => !['type', 'document'].includes(key)) || typeof schema.document !== 'string')
      throw new Error(`${path}: A schema document cannot be combined with native constraints`)
    const original = schemaDocument(schema)
    if (schema.type !== original.type) throw new Error(`${path}: Schema document root type differs from its declared shape`)
    documentValidator(schema.document)
    return
  }
  // The null type is the string "null"; a null value in its place is the most common mistake here.
  if (schema.type !== undefined && !schemaTypes.includes(schema.type)) {
    throw new Error(`${path}: Unsupported schema type ${JSON.stringify(schema.type) ?? typeof schema.type}; type is one of the strings ${schemaTypes.join(', ')}`)
  }
  const allowed = schemaKeywords(schema.type)
  const unsupported = Object.keys(schema).filter(key => !allowed.includes(key))
  if (unsupported.length) throw new Error(`${path}: Unsupported schema keyword: ${unsupported.join(', ')}; allowed for ${schema.type ?? 'any'}: ${allowed.join(', ')}${schema.type === undefined ? '. Declare the type explicitly when using type-specific constraints.' : ''}`)
  if (schema.description !== undefined && typeof schema.description !== 'string') throw new Error(`${path}: Invalid schema description`)
  if (Object.hasOwn(schema, 'const')) encode(schema.const)
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) throw new Error(`${path}: Invalid schema enum`)
  if (schema.enum && new Set(schema.enum.map(encode)).size !== schema.enum.length) throw new Error(`${path}: Duplicate enum values`)
  if (schema.oneOf !== undefined) {
    if (!Array.isArray(schema.oneOf) || !schema.oneOf.length) throw new Error(`${path}: oneOf requires nonempty schemas`)
    schema.oneOf.forEach((child, i) => validateSchema(child, `${path}.oneOf[${i}]`, depth + 1))
  }
  if ([schema.minimum, schema.maximum].some(bound => bound !== undefined && (typeof bound !== 'number' || !Number.isFinite(bound)))
    || (schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum)) throw new Error(`${path}: Invalid numeric bounds`)
  if (schema.type === 'array') {
    if (!schema.items) throw new Error(`${path}: Array schema requires items`)
    if ([schema.minItems, schema.maxItems].some(bound => bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0))
      || (schema.minItems !== undefined && schema.maxItems !== undefined && schema.minItems > schema.maxItems))
      throw new Error(`${path}: Invalid array bounds; minItems and maxItems must be nonnegative safe integers with minItems <= maxItems`)
    validateSchema(schema.items, `${path}.items`, depth + 1)
  }
  if (schema.type === 'object') {
    if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
      throw new Error(`${path}: Invalid additionalProperties`)
    }
    if (schema.properties !== undefined && (!isObject(schema.properties))) {
      throw new Error(`${path}: Invalid schema properties`)
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) validateSchema(child, `${path}.properties[${JSON.stringify(key)}]`, depth + 1)
    if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(key => typeof key !== 'string')
      || new Set(schema.required).size !== schema.required.length)) throw new Error(`${path}: Invalid required fields`)
  }
}

export function validateValue(value: unknown, schema: Schema, path = '$'): void {
  if (schema.document !== undefined) {
    const invalid = documentValidator(schema.document)(value)
    if (invalid) throw new Error(`${path}: ${invalid}`)
    return
  }
  if (Object.hasOwn(schema, 'const') && encode(value) !== encode(schema.const)) throw new Error(`${path}: expected constant ${encode(schema.const)}`)
  if (schema.oneOf) {
    const matches = schema.oneOf.filter(child => { try { validateValue(value, child, path); return true } catch { return false } })
    if (matches.length !== 1) throw new Error(`${path}: expected exactly one matching oneOf alternative; matched ${matches.length}. Compare the declared alternatives and supply one complete valid form. Do not combine fields from mutually exclusive forms.${schema.description ? ' ' + schema.description : ''}`)
  }
  if (schema.type === undefined) encode(value)
  const valid = schema.type === undefined ? true : schema.type === 'null' ? value === null
    : schema.type === 'array' ? Array.isArray(value)
    : schema.type === 'object' ? isObject(value)
    : schema.type === 'integer' ? typeof value === 'number' && Number.isSafeInteger(value)
    : schema.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
    : typeof value === schema.type
  if (!valid) throw new Error(`${path}: expected ${schema.type}; received ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}. Values are not coerced: use the declared JSON type, not a string containing its representation.${schema.description ? ' ' + schema.description : ''}`)
  if (schema.enum && !schema.enum.some(candidate => encode(candidate) === encode(value))) {
    throw new Error(`${path}: expected one of ${encode(schema.enum)}`)
  }
  if (typeof value === 'number' && (schema.minimum !== undefined && value < schema.minimum
    || schema.maximum !== undefined && value > schema.maximum)) {
    throw new Error(`${path}: expected ${[schema.minimum === undefined ? '' : `>= ${schema.minimum}`,
      schema.maximum === undefined ? '' : `<= ${schema.maximum}`].filter(Boolean).join(' and ')}; received ${value}${schema.description ? `. ${schema.description}` : ''}`)
  }
  if (schema.type === 'array') {
    const array = value as readonly unknown[]
    if (schema.minItems !== undefined && array.length < schema.minItems
      || schema.maxItems !== undefined && array.length > schema.maxItems)
      throw new Error(`${path}: expected array length ${[schema.minItems === undefined ? '' : `>= ${schema.minItems}`,
        schema.maxItems === undefined ? '' : `<= ${schema.maxItems}`].filter(Boolean).join(' and ')}; received ${array.length}${schema.description ? `. ${schema.description}` : ''}`)
    array.forEach((item, i) => validateValue(item, schema.items!, `${path}[${i}]`))
  }
  if (schema.type === 'object') {
    const object = value as Record<string, unknown>
    for (const key of schema.required ?? []) if (!Object.hasOwn(object, key)) {
      const child = schema.properties?.[key]
      throw new Error(`${path}: missing ${key}${child?.type ? ` (expected ${child.type})` : ''}. Supply this required field in the same object.${child?.description ? ' ' + child.description : ''}`)
    }
    for (const [key, item] of Object.entries(object)) {
      const child = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties![key] : undefined
      if (child) validateValue(item, child, `${path}.${key}`)
      else if (schema.additionalProperties === false) {
        throw new Error(`${path}: unexpected ${key}; allowed fields: ${Object.keys(schema.properties ?? {}).join(', ') || '(none)'}. Remove undeclared fields and pass the declared business arguments directly. Do not add input, with or configuration wrappers unless this schema explicitly declares them.`)
      }
    }
  }
}

export function validateInput(definition: ToolDefinition, args: unknown): void {
  try {
    if (args !== undefined) encode(args)
    if (definition.input !== undefined) validateValue(args, definition.input)
  } catch (error) {
    throw new InvalidParams(`Input of ${definition.name}: ${error instanceof Error ? error.message : 'Invalid invocation parameters'}`, {cause: error})
  }
}

export function validateOutput(definition: ToolDefinition, value: unknown): void {
  try {
    encode(value)
    if (definition.output !== undefined) validateValue(value, definition.output)
  }
  catch (error) {
    throw new Error(`Output of ${definition.name}: ${error instanceof Error ? error.message : 'Invalid result'}`, {cause: error})
  }
}
