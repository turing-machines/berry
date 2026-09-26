import { address, immutable, type Json } from './value.ts'

export type Reference = Readonly<{ $ref: string }>
const pattern = /^sha256:[0-9a-f]{64}$/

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

export class Memory {
  readonly #values = new Map<string, Json>()

  has(ref: string): boolean { return this.#values.has(ref) }
  get size(): number { return this.#values.size }
  get(ref: string): Json {
    if (!this.#values.has(ref)) throw new Error(`Unknown value: ${ref}`)
    return this.#values.get(ref)!
  }

  // The journal persists before publishing. Preparation cannot leak rejected values.
  prepare(values: readonly Json[]): Readonly<{ refs: readonly string[]; publish: () => void }> {
    const supplied = values.map(value => immutable(value))
    const refs = supplied.map(address)
    const available = new Set(refs)
    for (const value of supplied) for (const ref of references(value)) {
      if (!available.has(ref) && !this.#values.has(ref)) throw new Error(`Unresolved content reference: ${ref}`)
    }
    return Object.freeze({ refs: Object.freeze(refs), publish: () => {
      for (let index = 0; index < supplied.length; index++) this.#values.set(refs[index]!, supplied[index]!)
    } })
  }

  put(value: Json): string {
    const prepared = this.prepare([value])
    prepared.publish()
    return prepared.refs[0]!
  }

  closure(root: string): readonly string[] {
    const visited = new Set<string>(), active = new Set<string>(), result: string[] = []
    const pending: { ref: string; exit: boolean }[] = [{ ref: root, exit: false }]
    while (pending.length) {
      const { ref, exit } = pending.pop()!
      if (exit) { active.delete(ref); visited.add(ref); result.push(ref); continue }
      if (visited.has(ref)) continue
      if (active.has(ref)) throw new Error('Cyclic content references')
      const edges = references(this.get(ref))
      active.add(ref)
      pending.push({ ref, exit: true })
      for (let index = edges.length - 1; index >= 0; index--) pending.push({ ref: edges[index]!, exit: false })
    }
    return Object.freeze(result)
  }
}
