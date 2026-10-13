import {utf8Length} from '../../utils/utf8.ts'
import { digest, encode, immutable, parse, type Json } from './value.ts'
import { closure } from './closure.ts'
import {references} from './reference.ts'
import {packDocument, readDocumentSync, documentLinks, documentReferences, validateBlock, validateStoredValue, type StoredValue} from './document.ts'
import {ValueCache} from './cache.ts'
export {reference, isReference, references, type Reference} from './reference.ts'

export class UnresolvedContentReference extends Error {
  readonly ref: string
  constructor(ref: string) { super(`Unresolved content reference: ${ref}`); this.ref = ref }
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
  readonly #values = new Map<string, StoredValue>()
  readonly #blocks = new Map<string, Json>()
  readonly #links = new Map<string, ReturnType<typeof documentLinks>>()
  readonly #cache = new ValueCache(1024 * 1024)

  has(ref: string): boolean { return this.#values.has(ref) }
  get size(): number { return this.#values.size }
  get(ref: string): Json {
    const stored = this.stored(ref), cached = this.#cache.get(ref)
    if (cached !== undefined) return cached
    const value = readDocumentSync(stored.root, ref => this.block(ref))
    this.#cache.put(ref, value)
    return value
  }

  stored(ref: string): StoredValue {
    const value = this.#values.get(ref)
    if (!value) throw new Error(`Unknown value: ${ref}`)
    return value
  }

  block(ref: string): Json {
    const block = this.#blocks.get(ref)
    if (block === undefined) throw new Error(`Unknown content block: ${ref}`)
    return block
  }

  // Untrusted packed input is private until every logical address and reference
  // has been checked. There is no second raw-value collection or re-encoding.
  admitPacked(values: ReadonlyMap<string, StoredValue>, blocks: ReadonlyMap<string, Json>): void {
    const held = new Map<string, Json>()
    for (const [ref, block] of blocks) {validateBlock(ref, block); held.set(ref, parse(encode(block)))}
    const stored = new Map<string, StoredValue>()
    for (const [ref, descriptor] of values) {
      validateStoredValue(descriptor)
      const value = readDocumentSync(descriptor.root, ref => held.get(ref) ?? this.block(ref))
      const encoded = encode(value)
      if (digest(encoded) !== ref || utf8Length(encoded) !== descriptor.bytes) throw new Error('Invalid immutable value')
      for (const child of references(value)) if (!values.has(child) && !this.has(child)) throw new UnresolvedContentReference(child)
      stored.set(ref, immutable(descriptor))
    }
    for (const [ref, block] of held) {this.#blocks.set(ref, block); this.#links.set(ref, documentLinks(block))}
    for (const [ref, descriptor] of stored) this.#values.set(ref, descriptor)
  }

  // The journal persists before publishing. Preparation cannot leak rejected values.
  prepare(values: readonly Json[]): Readonly<{ refs: readonly string[]; values: readonly Json[]; publish: () => void }> {
    const { refs, values: supplied } = prepareValues(values, ref => this.has(ref))
    const blocks = new Map<string, Json>(), stored = new Map<string, StoredValue>()
    for (const [index, value] of supplied.entries()) if (!this.has(refs[index]!)) {
      // Own each small page independently. A sliced string must not keep the
      // original multi-megabyte caller snapshot alive behind a tiny leaf.
      stored.set(refs[index]!, packDocument(value, (ref, block) => {if (!this.#blocks.has(ref)) blocks.set(ref, parse(encode(block)))}))
    }
    return Object.freeze({ refs, values: supplied, publish: () => {
      for (const [ref, block] of blocks) {this.#blocks.set(ref, block); this.#links.set(ref, documentLinks(block))}
      for (const [ref, value] of stored) this.#values.set(ref, value)
      for (let index = 0; index < supplied.length; index++) this.#cache.put(refs[index]!, supplied[index]!)
    } })
  }

  put(value: Json): string {
    const prepared = this.prepare([value])
    prepared.publish()
    return prepared.refs[0]!
  }

  closure(root: string, limit = Number.MAX_SAFE_INTEGER): IterableIterator<string> {
    return closure(root, ref => documentReferences(this.stored(ref).root.$ref, ref => this.#links.get(ref)!), limit)
  }
}
