import type {Schema} from '../../../runtime/linking/contract.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import {isObject} from '../../../utils/object.ts'
import {readJsonText} from '../../../utils/json-text.ts'

// Strict functions require closed objects with every field present. Use null
// for omission only where the local type excludes it. Leave open, nullable
// and composite schemas in their original form, including their constraints.
const keywords = new Set(['type', 'description', 'properties', 'required', 'additionalProperties', 'items',
  'minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'enum', 'const'])

function scalarType(value: Value): string | undefined {
  if (typeof value === 'string') return 'string'
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number' && Number.isFinite(value)) return Number.isInteger(value) ? 'integer' : 'number'
  return undefined
}

function enumType(values: readonly Value[], declared?: string): string | undefined {
  if (!values.length) return undefined
  let inferred: string | undefined
  for (const item of values) {
    const kind = scalarType(item)
    if (!kind) return undefined
    if (inferred === undefined) inferred = kind
    else if (inferred !== kind) {
      if ((inferred === 'integer' && kind === 'number') || (inferred === 'number' && kind === 'integer')) inferred = 'number'
      else return undefined
    }
  }
  if (declared !== undefined && declared !== inferred && !(declared === 'number' && inferred === 'integer')) return undefined
  return declared ?? inferred
}

export function strictParameters(schema: Schema): Schema | undefined {
  let fields = 0
  function project(node: Value | undefined, depth: number, optional = false): Schema | undefined {
    if (!isObject(node) || depth > 10 || Object.keys(node).some(key => !keywords.has(key))) return
    if ('enum' in node || 'const' in node) {
      if ('enum' in node && 'const' in node) return
      const declared = typeof node.type === 'string' ? node.type : node.type === undefined ? undefined : ''
      if (declared === '' || declared === 'null') return
      const values = 'enum' in node ? (Array.isArray(node.enum) ? node.enum : undefined) : [node.const!]
      if (!values) return
      const base = enumType(values, declared)
      if (!base) return
      const {const: _, ...rest} = node
      const type = optional ? [base, 'null'] : base
      const projected = optional ? [...values, null] : values
      return {...rest, type, enum: projected}
    }
    if (typeof node.type !== 'string' || node.type === 'null') return
    const type = optional ? [node.type, 'null'] : node.type
    if (node.type === 'array') {
      const items = project(node.items, depth + 1)
      if (items) return {...node, type, items}
      return
    }
    if (node.type !== 'object') return optional ? {...node, type} : node
    if (node.additionalProperties !== false || !isObject(node.properties)) return
    const required = new Set(Array.isArray(node.required) ? node.required : [])
    const names = Object.keys(node.properties)
    fields += names.length
    if (fields > 5000) return
    const properties: Record<string, Schema> = Object.create(null)
    for (const name of names) {
      const child = project(node.properties[name], depth + 1, !required.has(name))
      if (!child) return
      properties[name] = child
    }
    return {...node, type, properties, required: names}
  }
  return project(schema, 1)
}

export function readArguments(text: string, strict?: Schema): Value {
  // Only projected optional fields have a union type in this wire format.
  // Never drop unknown keys or nulls in unprojected arguments.
  function decode(value: unknown, node: Schema) {
    if (Array.isArray(value) && isObject(node.items)) {
      for (const item of value) decode(item, node.items)
    } else if (isObject(value) && isObject(node.properties)) {
      for (const name of Object.keys(value)) {
        const child = node.properties[name]
        if (!isObject(child)) continue
        if (value[name] === null && Array.isArray(child.type)) delete value[name]
        else decode(value[name], child)
      }
    }
  }
  const value = readJsonText(text)
  if (strict) decode(value, strict)
  return value
}
