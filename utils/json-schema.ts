import type {Value} from '../runtime/memory/value.ts'
import {isObject} from './object.ts'

// Traverse schema positions only. Annotations and instance data under
// const, enum or examples are opaque. A visitor can stop at its own boundary.
export function mapSchema(schema: Value, visit: (node: Record<string, Value>) => void | false): Value {
  const map = (input: Value): Value => {
    if (!isObject(input)) return input
    const value: Record<string, Value> = {...input}
    if (visit(value) === false) return input
    for (const keyword of ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']) if (isObject(value[keyword]))
      value[keyword] = Object.fromEntries(Object.entries(value[keyword]).map(([name, child]) => [name, map(child)]))
    for (const keyword of ['items', 'additionalItems', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'contains', 'propertyNames', 'not', 'if', 'then', 'else', 'contentSchema'])
      if (value[keyword] !== undefined) value[keyword] = Array.isArray(value[keyword]) ? value[keyword].map(map) : map(value[keyword])
    for (const keyword of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) if (Array.isArray(value[keyword])) value[keyword] = value[keyword].map(map)
    return value
  }
  return map(schema)
}

// Moving an anonymous document under a protocol property changes its JSON
// Pointers. An explicit $id establishes its own reference base.
export function envelopeSchema(schema: Readonly<Record<string, Value>>, property: string, required = true): Readonly<Record<string, Value>> {
  const prefix = '#/properties/' + property.replace(/~/g, '~0').replace(/\//g, '~1')
  const child = mapSchema(schema, node => {
    if (node.$id !== undefined) return false
    for (const key of ['$ref', '$dynamicRef']) if (typeof node[key] === 'string'
      && (node[key] === '#' || node[key].startsWith('#/'))) node[key] = prefix + node[key].slice(1)
  })
  return {...(schema.$schema === undefined ? {} : {$schema: schema.$schema}), type: 'object',
    properties: {[property]: child}, required: required ? [property] : [], additionalProperties: false}
}
