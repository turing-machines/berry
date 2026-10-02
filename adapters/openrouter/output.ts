import {encode, type Json} from '../../machine/memory/value.ts'
import {validateValue, type Schema} from '../../machine/control/tool-definition.ts'
import {outputGrammar as anthropicOutput} from '../anthropic/output.ts'

// A response grammar is a provider transport constraint, not the routine's
// output contract. Never make optional fields required or replace exclusive
// alternatives with anyOf. The original schema remains in instructions and
// final-value validation, including when no exact strict grammar is available.
export function outputGrammar(schema: Schema, model: string): Json | undefined {
  if (model.startsWith('anthropic/')) return anthropicOutput(schema)
  if (!model.startsWith('openai/')) return schema as Json
  let properties = 0, enums = 0, characters = 0
  const lower = (source: Schema, depth: number): Record<string, Json> | undefined => {
    if (depth > 10) return undefined
    let node = source
    if (node.oneOf) {
      if (!node.oneOf.every(choice => Object.hasOwn(choice, 'const')
        && Object.keys(choice).every(key => key === 'const' || key === 'description'))) return undefined
      const choices = [...new Map(node.oneOf.map(choice => [encode(choice.const), choice.const!])).values()]
        .filter(value => { try { validateValue(value, node); return true } catch { return false } })
      if (!choices.length) throw new Error('Output schema has no valid constant alternative')
      const {oneOf: _, ...rest} = node
      node = {...rest, enum: choices}
    }
    const choices = Object.hasOwn(node, 'const') ? [node.const!] : node.enum
    const types = choices?.map(value => value === null ? 'null' : typeof value)
    const type = node.type ?? (types?.length && types.every(type => type === types[0])
      && ['string', 'number', 'boolean', 'null'].includes(types[0]!) ? types[0] : undefined)
    if (!type) return undefined
    if (choices) {
      // Compound constants need a different wire representation. Do not assume
      // that an upstream grammar implements arbitrary JSON-valued const/enum.
      if (choices.some(value => value !== null && typeof value === 'object')) return undefined
      enums += choices.length
      const size = choices.reduce<number>((sum, value) => sum + (typeof value === 'string' ? value.length : 0), 0)
      if (choices.length > 250 && size > 15000) return undefined
      characters += size
    }
    const result: Record<string, Json> = {...node, type} as Record<string, Json>
    if (type === 'object') {
      const fields = Object.entries(node.properties ?? {}), required = new Set(node.required ?? [])
      if (node.additionalProperties !== false || fields.length !== required.size || fields.some(([key]) => !required.has(key))) return undefined
      properties += fields.length
      characters += fields.reduce((sum, [name]) => sum + name.length, 0)
      const lowered: Record<string, Json> = {}
      for (const [name, field] of fields) {
        const value = lower(field, depth + 1)
        if (!value) return undefined
        Object.defineProperty(lowered, name, {value, enumerable: true})
      }
      result.properties = lowered
      result.required = [...required]
    } else if (type === 'array') {
      const item = node.items && lower(node.items, depth + 1)
      if (!item) return undefined
      result.items = item
    }
    return result
  }
  const result = lower(schema, 1)
  return properties <= 5000 && enums <= 1000 && characters <= 120000 ? result : undefined
}
