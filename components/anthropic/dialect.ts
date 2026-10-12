import {validateValue} from '../../machine/control/tool-definition.ts'
import type {Json} from '../../machine/memory/value.ts'
import {plainDialect, objectToolCodec, type Dialect} from '../../adapters/models/dialect.ts'
import {jsonTool} from '../../adapters/models/json-values.ts'

// Anthropic accepts unions within properties, but refuses combinators at the
// tool root. A reversible envelope preserves every original constraint. Open
// JSON arguments use the shared explicit JSON-text codec: live Opus returned
// strings for numbers even with an exhaustive union of concrete JSON types.
export const anthropicDialect: Dialect = {
  text: plainDialect.text,
  tool(schema, document) {
    if (document) return objectToolCodec(schema)
    if (!['oneOf', 'anyOf', 'allOf'].some(key => Object.hasOwn(schema, key))) return jsonTool(schema)
    const wrapped = {type: 'object' as const, properties: {input: schema}, required: ['input'], additionalProperties: false as const}
    const codec = jsonTool(wrapped)
    return {schema: codec.schema, decode(value) {
      const decoded = codec.decode(value)
      validateValue(decoded, wrapped)
      return (decoded as Record<string, Json>).input!
    }}
  },
}
