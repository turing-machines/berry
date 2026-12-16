import {isDigest, references} from './reference.ts'
import type {Value} from './value.ts'
import {isObject} from '../../utils/object.ts'

// A logical descriptor and permission to consume its original bytes are
// different facts. Retaining JSON identical to a file manifest cannot lend
// bytes that the current Call never received.
export type Operands = Readonly<Record<string, 'file' | readonly string[]>>

export function readOperands(value: unknown): Operands {
  if (!isObject(value) || Object.entries(value).some(([ref, kind]) => !isDigest(ref)
    || kind !== 'file' && (!Array.isArray(kind) || kind.some(link => !isDigest(link) || !Object.hasOwn(value, link)))))
    throw new Error('Invalid retained content authority')
  return Object.freeze({...value}) as Operands
}

export function delegated(input: Value, held: Operands): Operands {
  const result: Record<string, 'file' | readonly string[]> = {}, pending = [...references(input)]
  while (pending.length) {
    const ref = pending.pop()!, grant = held[ref]
    if (!grant || Object.hasOwn(result, ref)) continue
    result[ref] = grant
    if (grant !== 'file') pending.push(...grant)
  }
  return result
}

export function extendOperands(current: Operands, supplied: Operands): Operands {
  const added = Object.entries(supplied).filter(([ref, kind]) => !current[ref] || current[ref] !== 'file' && kind === 'file')
  return added.length ? Object.freeze({...current, ...Object.fromEntries(added)}) : current
}
