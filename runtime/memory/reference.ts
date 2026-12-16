import type {Value} from './value.ts'

export type Reference = Readonly<{$ref: string}>
const pattern = '^sha256:[0-9a-f]{64}$'
const digest = new RegExp(pattern)
export const digestSchema = {type: 'string', pattern} as const
export const referenceSchema = {type: 'object', additionalProperties: false, required: ['$ref'], properties: {$ref: digestSchema}} as const
export const isDigest = (value: unknown): value is string => typeof value === 'string' && digest.test(value)

function readDigest(value: unknown): string {
  if (!isDigest(value)) throw new Error('Invalid content reference')
  return value
}

export function isReference(value: unknown): value is Reference {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !('$ref' in value)) return false
  const keys = Object.keys(value)
  return keys.length === 1 && keys[0] === '$ref' && isDigest(value.$ref)
}

export function reference(ref: string): Reference {
  return Object.freeze({$ref: readDigest(ref)})
}

// Only explicit reference values form edges. A hash in instructions is text,
// and neither spelling grants access to content outside the supplied closure.
export function references(value: Value): readonly string[] {
  const found = new Set<string>(), pending = [value]
  while (pending.length) {
    const item = pending.pop()!
    if (isReference(item)) found.add(item.$ref)
    else if (item !== null && typeof item === 'object') for (const value of Object.values(item)) pending.push(value)
  }
  return [...found].sort()
}
