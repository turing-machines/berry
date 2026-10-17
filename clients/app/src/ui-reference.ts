import {isMediaPart, readContent, type MediaPart} from '../../../machine/ports/content.ts'
import type {Json} from '../../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'

/** A presentation address. It grants no operation and creates no work. */
export type UIReference = {kind: 'thread' | 'execution'; id: string} | {kind: 'file'; part: MediaPart}
// Work a reference opens beside the conversation: a thread, or technical work.
export type OpenedReference = Exclude<UIReference, {kind: 'file'}>

export function readUIReference(value: unknown): UIReference {
  if (isObject(value) && hasKeys(value, ['kind', 'id']) && (value.kind === 'thread' || value.kind === 'execution')
    && typeof value.id === 'string' && /^[A-Za-z0-9._:/-]{1,512}$/.test(value.id)) return {kind: value.kind, id: value.id}
  if (isObject(value) && hasKeys(value, ['kind', 'part']) && value.kind === 'file') {
    const part = readContent({parts: [value.part as Json]})?.parts[0]
    if (part && isMediaPart(part)) return {kind: 'file', part}
  }
  throw new Error('Invalid UI reference')
}
