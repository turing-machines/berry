import {contextPage} from './context/projection.ts'
import type {Schema} from './control/tool-definition.ts'
import type {ContentReader} from './memory/retained.ts'
import {reference, type Reference} from './memory/reference.ts'
import type {Json} from './memory/value.ts'
import {readTranscript} from './ports/transcript.ts'

export const historyReadSchema: Schema = {type: 'object', properties: {
  value: {type: 'object', properties: {$ref: {type: 'string'}}, required: ['$ref'], additionalProperties: false},
  path: {type: 'array', maxItems: 32, items: {oneOf: [{type: 'string'}, {type: 'integer', minimum: 0}]}, description: 'Exact object keys or array indices inside this original value; default [] selects the whole value.'},
  offset: {type: 'integer', minimum: 0}, limit: {type: 'integer', minimum: 4, maximum: 32768},
}, required: ['value'], additionalProperties: false}
export type HistoryRead = Readonly<{value: Reference; path?: readonly (string | number)[]; offset?: number; limit?: number}>

// The owner admits exactly one original value or its declared transcript chunks.
// A known digest, arbitrary graph edge or physical storage page grants no read.
export async function readHistoryValue(memory: ContentReader, root: Reference, input: HistoryRead, transcript?: Reference) {
  if (input.value.$ref !== root.$ref && input.value.$ref !== transcript?.$ref) {
    if (!transcript || !readTranscript(await memory.get(transcript.$ref)).chunks.some(chunk => chunk.$ref === input.value.$ref))
      throw new Error('Value is outside this original history source')
  }
  const path = input.path ?? []
  let value: unknown = await memory.get(input.value.$ref)
  for (const key of path) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) !== (typeof key === 'number') || !Object.hasOwn(value, key))
      throw new Error('The selected path is absent from the original history value')
    value = (value as Record<string | number, unknown>)[key]
  }
  if (value === undefined) throw new Error('The selected path is absent from the original history value')
  return {value: reference(input.value.$ref), path, ...contextPage(value as Json, input.offset ?? 0, input.limit ?? 4096, {text: true, maximum: 32768})}
}
