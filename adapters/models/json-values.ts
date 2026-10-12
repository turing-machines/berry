import type { Schema } from '../../machine/control/tool-definition.ts'
import { encode, type Json } from '../../machine/memory/value.ts'
import { isObject } from '../../utils/object.ts'
import {objectToolCodec, type ToolCodec} from './dialect.ts'
import { modelJson } from './json-text.ts'

type JsonCodec = ToolCodec & Readonly<{ encode(value: Json): Json }>

// Some native tool grammars cannot represent a value without a concrete type
// or an object with arbitrary keys. Advertise the encoding before generation;
// never guess whether an ordinary returned string was intended to be JSON.
function jsonValues(schema: Schema): JsonCodec {
  const codec = valueCodec(schema)
  return { ...codec, schema: { ...codec.schema, ...(schema.enum ? { enum: schema.enum.map(codec.encode) } : {}) } }
}

function valueCodec(schema: Schema): JsonCodec {
  if (schema.type === undefined || schema.type === 'object' && schema.additionalProperties !== false) {
    return {
      schema: { type: 'string', description: `${schema.description ? schema.description + '\n' : ''}For this field only: a JSON-encoded value matching ${encode(schema)}. Encode objects, arrays, numbers, booleans and null as JSON text. Encode a string with JSON quotes, including strings such as "null" or "42". Other fields follow their own schemas.`,
      },
      encode,
      decode(value) {
        if (typeof value !== 'string') throw new Error('Expected a JSON-encoded string')
        return modelJson(value)
      },
    }
  }
  if (schema.type === 'object') {
    const children = Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, value]) => [key, jsonValues(value)]))
    return {
      schema: { ...schema, properties: Object.fromEntries(Object.entries(children).map(([key, value]) => [key, value.schema])) },
      encode: value => isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) =>
        [key, Object.hasOwn(children, key) ? children[key]!.encode(item) : item])) : value,
      decode: value => isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) =>
        [key, Object.hasOwn(children, key) ? children[key]!.decode(item) : item])) : value,
    }
  }
  if (schema.type === 'array') {
    const item = jsonValues(schema.items!)
    return { schema: { ...schema, items: item.schema },
      encode: value => Array.isArray(value) ? value.map(item.encode) : value,
      decode: value => Array.isArray(value) ? value.map(item.decode) : value }
  }
  return { schema: schema.type === 'string' ? { ...schema,
    description: `${schema.description ? schema.description + '\n' : ''}Plain string: use the literal text. Do not add JSON-value encoding or surrounding quotes.` } : schema,
    encode: value => value, decode: value => value }
}

export function jsonTool(schema: Schema, document = false): ToolCodec {
  // Complete protocol documents already describe their values precisely. Native
  // open-JSON encodings must not erase foreign constraints or reference scopes.
  if (document) return objectToolCodec(schema)
  const codec = jsonValues(schema)
  if (codec.schema.type === 'object') return codec
  // Function APIs still require an object at the outer boundary.
  return { schema: { type: 'object', properties: { input: codec.schema }, required: ['input'], additionalProperties: false },
    decode(value) {
      if (!isObject(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'input')) {
        throw new Error('Expected an object containing only input')
      }
      return codec.decode(value.input!)
    } }
}
