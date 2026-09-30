import type {Json} from '../../machine/memory/value.ts'
import {encode} from '../../machine/memory/value.ts'
import type {Schema} from '../../machine/control/tool-definition.ts'
import {modelContent} from './format.ts'

// Presentation only: original typed input stays in the accepted invocation.
// JSON-encoded labels and leaves preserve types, escaping and empty values.
export function presentInput(value: Json, schema?: Schema): Json {
  if (!schema || modelContent(value)) return value
  const described = (s: Schema): boolean => !!s.description || Object.values(s.properties ?? {}).some(described) || !!s.items && described(s.items)
  if (!described(schema)) return value
  const lines: string[] = []
  function visit(value: Json, schema: Schema | undefined, path: string): void {
    const label = schema?.description ? ` ${encode(schema.description)}` : ''
    if (value === null || typeof value !== 'object' || Object.keys(value).length === 0) {
      lines.push(`${path}${label}: ${encode(value)}`)
      return
    }
    lines.push(`${path}${label}: ${Array.isArray(value) ? 'array' : 'object'}`)
    for (const [key,child] of Object.entries(value)) visit(child,Array.isArray(value) ? schema?.items : schema?.properties?.[key],`${path}[${encode(Array.isArray(value) ? Number(key) : key)}]`)
  }
  visit(value,schema,'$')
  return lines.join('\n')
}
