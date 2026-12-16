import jsonPatch, {type Operation} from 'fast-json-patch'
import {copyWithSize} from '../../runtime/memory/value.ts'

// RFC 6902 is the delta format for live observations as well as documents.
export function observationChange(current: unknown, next: unknown): readonly Operation[] {
  const patch: Operation[] = current !== null && typeof current === 'object' && next !== null && typeof next === 'object'
    && Array.isArray(current) === Array.isArray(next) ? jsonPatch.compare(current, next) : [{op: 'replace', path: '', value: next}]
  // These are valid JSON property names, but an incremental path through them
  // is deliberately forbidden by the patch validator. Replace the root instead.
  return patch.some(item => item.path.split('/').includes('__proto__') || item.path.includes('/constructor/prototype'))
    ? [{op: 'replace', path: '', value: next}] : patch
}

// RFC 6902 owns paths, indices and preconditions. Every document applies an
// atomic patch to a private copy, then validates its own native invariants.
export function patchDocument(value: unknown, patch: readonly Operation[]): unknown {
  const operations = copyWithSize(patch, Number.MAX_SAFE_INTEGER).value
  if (!Array.isArray(operations)) throw new Error('Expected a JSON Patch array')
  return jsonPatch.applyPatch(copyWithSize(value, Number.MAX_SAFE_INTEGER).value, operations, true).newDocument
}
