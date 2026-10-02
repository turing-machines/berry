import {isReference, type Reference} from '../memory/memory.ts'
import {readDocument, retainDocument} from '../memory/document.ts'
import type {ContentReader, ContentWriter} from '../memory/retained.ts'
import type {Json} from '../memory/value.ts'
import type {Schema} from '../control/tool-definition.ts'

export type RetainedRequest = Readonly<{prepared: Reference}>
export const requestSchema: Schema = {type: 'object', properties: {
  prepared: {type: 'object', properties: {$ref: {type: 'string'}}, required: ['$ref'], additionalProperties: false},
}, required: ['prepared'], additionalProperties: false}

export function retainRequest(request: Json, memory: ContentWriter): RetainedRequest {
  return {prepared: retainDocument(request, memory)}
}

export async function readRequest(value: unknown, memory?: ContentReader): Promise<unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1
    && 'prepared' in value && isReference(value.prepared as Json)) {
    if (!memory) throw new Error('Prepared request requires its retained content')
    return readDocument(value.prepared as Reference, memory)
  }
  throw new Error('Invalid retained model request')
}
