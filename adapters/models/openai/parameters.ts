import type {Schema} from '../../../runtime/linking/contract.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import {isObject} from '../../../utils/object.ts'
import {readJsonText} from '../../../utils/json-text.ts'

// Strict functions require closed objects with every field present. Use null
// for omission only where the local type excludes it. Leave open, nullable
// and composite schemas in their original form, including their constraints.
const keywords = new Set(['type', 'description', 'properties', 'required', 'additionalProperties', 'items',
  'minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern'])

export function strictParameters(schema: Schema): Schema | undefined {
  let fields = 0
  function project(node: Value | undefined, depth: number, optional = false): Schema | undefined {
    if (!isObject(node) || typeof node.type !== 'string' || node.type === 'null' || depth > 10
      || Object.keys(node).some(key => !keywords.has(key))) return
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
