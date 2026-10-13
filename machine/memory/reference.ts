import type {Json} from './json.ts'

export type Reference = Readonly<{$ref: string}>
const pattern = /^sha256:[0-9a-f]{64}$/

export function reference(ref: string): Reference {
  if (!pattern.test(ref)) throw new Error('Invalid content reference')
  return Object.freeze({$ref: ref})
}

export function isReference(value: Json): value is Reference {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 1 && '$ref' in value && typeof value.$ref === 'string' && pattern.test(value.$ref)
}

// Only explicit references are edges; address-looking text remains data.
export function references(value: Json): readonly string[] {
  const found = new Set<string>(), pending = [value]
  while (pending.length) {
    const current = pending.pop()!
    if (isReference(current)) found.add(current.$ref)
    else if (current !== null && typeof current === 'object') for (const child of Object.values(current)) pending.push(child)
  }
  return [...found].sort()
}
