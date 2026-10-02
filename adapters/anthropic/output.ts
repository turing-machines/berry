import type {Schema} from '../../machine/control/tool-definition.ts'
import type {Json} from '../../machine/memory/value.ts'

// Messages structured output has a narrower grammar than Berry validation.
// The SDK transformer removes constraints and changes oneOf to anyOf. When
// exact representation is unavailable, keep the whole original schema in the
// instructions and final validation instead of emitting a different contract.
export function outputGrammar(schema: Schema): Json | undefined {
  const supported = (node: Schema): boolean => {
    if (!node.type || node.oneOf || node.minimum !== undefined || node.maximum !== undefined
      || node.maxItems !== undefined || node.minItems !== undefined && node.minItems > 1
      || node.enum?.some(value => value !== null && typeof value === 'object')
      || Object.hasOwn(node, 'const') && node.const !== null && typeof node.const === 'object') return false
    if (node.type === 'array') return !!node.items && supported(node.items)
    if (node.type === 'object') return node.additionalProperties === false
      && Object.values(node.properties ?? {}).every(supported)
    return true
  }
  return supported(schema) ? schema as Json : undefined
}
