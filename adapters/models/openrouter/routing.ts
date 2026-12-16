import {isObject} from '../../../utils/object.ts'
import {capture, type Value} from '../../../runtime/memory/value.ts'
import {Contract, type Schema} from '../../../runtime/linking/contract.ts'
import {providerPreferences, providerSchema} from './settings.ts'

// The catalog declares allowed settings, including restrictions of a particular
// route. This adapter owns wire support and never relaxes those restrictions.
const routing = new Contract({input: providerSchema}, 65536)

export function providerRouting(value: unknown, schema?: Schema): Readonly<Record<string, Value>> {
  const configured = capture(value ?? {}, 65536)
  routing.input(configured)
  if (!isObject(configured)) throw new Error('Expected OpenRouter provider preferences')
  const properties = isObject(schema?.properties) ? schema.properties : {}
  new Contract({input: {...schema, type: 'object', properties: {
    ...properties, require_parameters: {const: true}, allow_fallbacks: properties.allow_fallbacks ?? {type: 'boolean'},
  }, additionalProperties: false}}, 65536).input(configured)
  for (const key of ['order', 'only', 'ignore', 'quantizations']) {
    const items = configured[key]
    if (items !== undefined && (!Array.isArray(items) || (key === 'only' || key === 'quantizations') && !items.length
      || new Set(items).size !== items.length || items.some(item => typeof item !== 'string' || !item.trim() || item !== item.trim()))) {
      throw new Error(`Invalid OpenRouter provider ${key}`)
    }
  }
  for (const key of ['preferred_min_throughput', 'preferred_max_latency', 'max_price']) {
    if (isObject(configured[key]) && !Object.keys(configured[key]).length) throw new Error(`Empty OpenRouter provider ${key}`)
  }
  return Object.freeze(providerPreferences(configured))
}
