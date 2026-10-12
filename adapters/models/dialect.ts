import type { Schema } from '../../machine/control/tool-definition.ts'
import type { Json } from '../../machine/memory/value.ts'
import {isObject, hasKeys} from '../../utils/object.ts'

export type ToolCodec = Readonly<{ schema: Schema; decode(value: Json): Json }>

// Moving an anonymous schema into a provider envelope changes JSON Pointer
// locations. Rebase local pointers only in schema positions, never in const,
// enum, examples or other instance data. An explicit $id owns its own base URI.
export function envelopeSchema(schema: Schema, property: string): Schema {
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
  return {type: 'object', properties: {[property]: rebase(schema) as Schema}, required: [property], additionalProperties: false}
}

/** Preserve a root alternative schema inside a reversible object parameter. */
export function objectToolCodec(schema: Schema): ToolCodec {
  if (!['anyOf', 'oneOf', 'allOf', 'enum', 'const', 'not'].some(key => key in schema)) return {schema, decode: value => value}
  return {schema: envelopeSchema(schema, 'input'),
    decode(value) {
      if (!isObject(value) || !hasKeys(value, ['input'])) throw new Error('This tool requires its complete declared argument under input, without additional envelope fields')
      return value.input!
    }}
}

export interface TextDecoder {
  readonly value: string
  readonly error: string | undefined
  // Set when the refused text was the model's own tool-call markup: a call the
  // serving route left unparsed. The adapter presents it as a refused call so
  // that the model reads a result instead of regenerating the same response.
  readonly markup?: Readonly<{name: string | null}> | undefined
  write(fragment: string): string
  finish(): string
}

export interface Dialect {
  tool(schema: Schema, document?: boolean): ToolCodec
  text(): TextDecoder
}

class PlainText implements TextDecoder {
  #value = ''
  get value(): string { return this.#value }
  get error(): undefined { return undefined }
  write(fragment: string): string { this.#value += fragment; return fragment }
  finish(): string { return '' }
}

export const plainDialect: Dialect = {
  tool: schema => ({ schema, decode: value => value }),
  text: () => new PlainText(),
}
