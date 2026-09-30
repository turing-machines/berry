import {isObject} from '../../utils/object.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {validateValue, type Schema} from '../../machine/control/tool-definition.ts'
import {providerSchema} from './settings.ts'

// The catalog declares allowed settings, including restrictions of a particular
// connection. This adapter owns wire support and never relaxes those restrictions.
export function providerRouting(value: unknown, schema?: Schema): Readonly<Record<string, Json>> {
  const configured = value ?? {}
  validateValue(configured, providerSchema)
  if (!isObject(configured)) throw new Error('Expected OpenRouter provider preferences')
  const properties = schema?.properties ?? {}
  validateValue(configured, {...schema, type: 'object', properties: {
    ...properties, require_parameters: {const: true}, allow_fallbacks: properties.allow_fallbacks ?? {type: 'boolean'},
  }, additionalProperties: false})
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
  return immutable({allow_fallbacks: true, ...configured, require_parameters: true})
}
