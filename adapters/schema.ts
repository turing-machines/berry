import type {Schema} from '../machine/control/tool-definition.ts'
import {isObject} from '../utils/object.ts'

// Moving an anonymous document under a protocol parameter changes its JSON
// Pointer locations. Only schema positions move; const/enum/examples are data.
// An explicit $id establishes its own reference base and remains untouched.
export function envelopeSchema(schema: Schema, property: string, required = true): Schema {
  const prefix = '#/properties/' + property.replace(/~/g, '~0').replace(/\//g, '~1')
  const rebase = (input: unknown): unknown => {
    if (!isObject(input) || input.$id !== undefined) return input
    const value: Record<string, unknown> = {...input}
    for (const keyword of ['$ref', '$dynamicRef']) if (typeof value[keyword] === 'string'
      && (value[keyword] === '#' || value[keyword].startsWith('#/'))) value[keyword] = prefix + value[keyword].slice(1)
    for (const keyword of ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']) if (isObject(value[keyword]))
      value[keyword] = Object.fromEntries(Object.entries(value[keyword]).map(([name, child]) => [name, rebase(child)]))
    for (const keyword of ['items', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'contains', 'propertyNames', 'not', 'if', 'then', 'else', 'contentSchema'])
      if (value[keyword] !== undefined) value[keyword] = Array.isArray(value[keyword]) ? value[keyword].map(rebase) : rebase(value[keyword])
    for (const keyword of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) if (Array.isArray(value[keyword])) value[keyword] = value[keyword].map(rebase)
    return value
  }
  return {...('$schema' in schema ? {$schema: schema.$schema} : {}), type: 'object',
    properties: {[property]: rebase(schema) as Schema}, required: required ? [property] : [], additionalProperties: false}
}
