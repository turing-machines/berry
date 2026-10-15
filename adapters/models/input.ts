import type {Json} from '../../machine/memory/value.ts'
import {encode} from '../../machine/memory/value.ts'
import type {Schema} from '../../machine/control/tool-definition.ts'
import {modelContent} from './format.ts'
import {encodedRuns} from '../../machine/context/evidence.ts'

// Presentation only: original typed input stays in the accepted invocation.
// JSON-encoded labels and leaves preserve types, escaping and empty values.
export function presentInput(value: Json, schema?: Schema): Json {
  const content = modelContent(value)
  refuseEncodedText(content ? content.parts.flatMap((part, index) => 'text' in part ? [[`$.parts[${index}].text`, part.text] as const] : []) : textLeaves(value, '$'))
  if (!schema || content) return value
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

// Encoded bytes are not text to a model. A calorie estimator that received a
// photo as a base64 string spent 65,536 output tokens and minutes guessing at
// it and never saw the picture; refuse at once with the native media form.
function refuseEncodedText(texts: Iterable<readonly [string, string]>): void {
  for (const [path, text] of texts) {
    const run = encodedRuns(text)[0]
    if (run) throw new Error(`Routine input at ${path} carries ${run.length} characters of base64-encoded data as text. A model reads it as letters, never as the file it encodes. Pass an image as {parts:[{text:"..."},{mediaType:"image/jpeg",raw:"<base64>"}]} to a routine whose model selects input_modalities [text, image], and keep other encoded bytes out of model input.`)
  }
}

function* textLeaves(value: Json, path: string): Generator<readonly [string, string]> {
  if (typeof value === 'string') yield [path, value]
  else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value))
    yield* textLeaves(child, `${path}[${encode(Array.isArray(value) ? Number(key) : key)}]`)
}
