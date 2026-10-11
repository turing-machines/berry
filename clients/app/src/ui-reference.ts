import {readContent, type Part} from '../../../machine/ports/content.ts'
import type {Json} from '../../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'

/** A presentation address. It grants no operation and creates no work. */
export type UIReference = {kind: 'instance' | 'execution'; id: string} | {kind: 'file'; part: Exclude<Part, {text: string}>}

export function readUIReference(value: unknown): UIReference {
  if (isObject(value) && hasKeys(value, ['kind', 'id']) && (value.kind === 'instance' || value.kind === 'execution')
    && typeof value.id === 'string' && /^[A-Za-z0-9._:/-]{1,512}$/.test(value.id)) return {kind: value.kind, id: value.id}
  if (isObject(value) && hasKeys(value, ['kind', 'part']) && value.kind === 'file') {
    const part = readContent({parts: [value.part as Json]})?.parts[0]
    if (part && !('text' in part)) return {kind: 'file', part}
  }
  throw new Error('Invalid UI reference')
}
