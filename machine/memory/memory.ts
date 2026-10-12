import {utf8Length} from '../../utils/utf8.ts'
import { digest, encode, immutable, type Json } from './value.ts'
import { closure } from './closure.ts'

export type Reference = Readonly<{ $ref: string }>
const pattern = /^sha256:[0-9a-f]{64}$/

export class UnresolvedContentReference extends Error {
  readonly ref: string
  constructor(ref: string) { super(`Unresolved content reference: ${ref}`); this.ref = ref }
}

export function reference(ref: string): Reference {
  if (!pattern.test(ref)) throw new Error('Invalid content reference')
  return Object.freeze({ $ref: ref })
}

export function isReference(value: Json): value is Reference {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 1 && '$ref' in value && typeof value.$ref === 'string' && pattern.test(value.$ref)
}

// Only explicit content references are edges. Address-looking text stays data.
export function references(value: Json): readonly string[] {
  const found = new Set<string>(), pending = [value]
  while (pending.length) {
    const current = pending.pop()!
    if (isReference(current)) found.add(current.$ref)
    else if (current !== null && typeof current === 'object') for (const child of Object.values(current)) pending.push(child)
  }
  return [...found].sort()
}

export function prepareValues(values: readonly Json[], has: (ref: string) => boolean) {
  const supplied = Object.freeze(values.map(value => immutable(value)))
  const sizes: number[] = []
  const encodings: string[] = []
  const refs = Object.freeze(supplied.map(value => {
    const encoded = encode(value)
    encodings.push(encoded)
    sizes.push(utf8Length(encoded))
    return digest(encoded)
  })), available = new Set(refs)
  const edges = supplied.map(value => references(value))
  for (const children of edges) for (const ref of children) {
    if (!available.has(ref) && !has(ref)) throw new UnresolvedContentReference(ref)
  }
  return Object.freeze({ refs, values: supplied, edges, sizes: Object.freeze(sizes), encodings: Object.freeze(encodings) })
}

export class Memory {
  readonly #values = new Map<string, Json>()

  has(ref: string): boolean { return this.#values.has(ref) }
  get size(): number { return this.#values.size }
  get(ref: string): Json {
    if (!this.#values.has(ref)) throw new Error(`Unknown value: ${ref}`)
    return this.#values.get(ref)!
  }

  // The journal persists before publishing. Preparation cannot leak rejected values.
  prepare(values: readonly Json[]): Readonly<{ refs: readonly string[]; values: readonly Json[]; publish: () => void }> {
    const { refs, values: supplied } = prepareValues(values, ref => this.has(ref))
    return Object.freeze({ refs, values: supplied, publish: () => {
      for (let index = 0; index < supplied.length; index++) this.#values.set(refs[index]!, supplied[index]!)
    } })
  }

  put(value: Json): string {
    const prepared = this.prepare([value])
    prepared.publish()
    return prepared.refs[0]!
  }

  closure(root: string, limit = Number.MAX_SAFE_INTEGER): IterableIterator<string> {
    return closure(root, ref => references(this.get(ref)), limit)
  }
}
