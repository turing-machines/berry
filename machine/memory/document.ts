import {utf8Length} from '../../utils/utf8.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {digest, encode, immutable, EncodedValue, type Json} from './value.ts'
import {reference, isReference, references, type Reference} from './reference.ts'
import {retainText, decodeText, chunkLimits, type ChunkLimits} from './chunks.ts'
import type {ContentReader, ContentWriter} from './retained.ts'

type Entry = readonly [0, Json] | readonly [1, Reference]
type Item = Entry | readonly [Entry, Entry]
type Kind = 'object' | 'array'
const width = 32, inlineBytes = 128
export const documentLimits = Object.freeze({bytes: chunkLimits.bytes, nodes: chunkLimits.nodes, entries: 1_000_000})
export type DocumentLimits = ChunkLimits & Readonly<{entries: number}>
export type StoredValue = Readonly<{root: Reference; bytes: number}>

export function validateStoredValue(value: Json): asserts value is StoredValue {
  if (!isObject(value) || !hasKeys(value, ['bytes', 'root']) || !isReference(value.root as Json)
    || !Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1 || (value.bytes as number) > documentLimits.bytes)
    throw new Error('Invalid retained value descriptor')
}

export function packDocument(value: EncodedValue, put: (ref: string, block: Json) => void): StoredValue {
  if (!(value instanceof EncodedValue)) throw new Error('Content packing requires an encoded immutable value')
  if (value.bytes > documentLimits.bytes) throw new Error('Document byte limit exceeded')
  const root = retain(value.value, {async get() {throw new Error('Content encoding cannot read storage')}, put(block) {
    // The encoder constructs the page grammar. Own it once before publishing;
    // external pages still enter through validateBlock below.
    const owned = immutable(block), encoded = encode(owned)
    if (utf8Length(encoded) > 32768) throw new Error('Invalid retained content block')
    const ref = digest(encoded)
    put(ref, owned)
    return reference(ref)
  }}, documentLimits)
  return immutable({root, bytes: value.bytes})
}

export function validateBlock(ref: string, block: Json): ReturnType<typeof documentLinks> & Readonly<{bytes: number}> {
  const encoded = encode(block), bytes = utf8Length(encoded)
  if (digest(encoded) !== ref || bytes > 32768) throw new Error('Invalid retained content block')
  return {...documentLinks(block), bytes}
}

export function documentReferences(root: string, links: (ref: string) => ReturnType<typeof documentLinks>): readonly string[] {
  const pending = [root], seen = new Set<string>(), values = new Set<string>()
  while (pending.length) {
    const ref = pending.pop()!
    if (seen.has(ref)) continue
    seen.add(ref)
    const item = links(ref)
    for (const value of item.values) values.add(value)
    pending.push(...item.blocks)
  }
  return [...values].sort()
}

// Storage edges and caller content edges have different meanings. Index them
// once per shared page, never as another growing reference list per document.
export function documentLinks(node: Json): Readonly<{blocks: readonly string[]; values: readonly string[]}> {
  const blocks = new Set<string>(), values = new Set<string>()
  const invalid = (): never => {throw new Error('Invalid retained content block')}
  const link = (value: Json) => {if (!isReference(value)) invalid(); blocks.add((value as Reference).$ref)}
  const literal = (value: Json) => {if (!small(value)) invalid(); for (const ref of references(value)) values.add(ref)}
  const entry = (value: Json) => {
    if (!Array.isArray(value) || value.length !== 2) return invalid()
    if (value[0] === 0) literal(value[1]!)
    else if (value[0] === 1) link(value[1]!)
    else invalid()
  }
  if (!isObject(node)) invalid()
  const item = node as Record<string, Json>
  if (hasKeys(item, ['text']) && typeof item.text === 'string' && utf8Length(item.text) <= chunkLimits.leafBytes) return {blocks: [], values: []}
  if (hasKeys(item, ['bytes', 'parts']) && Number.isSafeInteger(item.bytes) && (item.bytes as number) > 0
    && Array.isArray(item.parts) && item.parts.length > 0 && item.parts.length <= width) for (const part of item.parts) link(part)
  else if (item.kind === 'value' && hasKeys(item, ['kind', 'value'])) literal(item.value!)
  else if (item.kind === 'string' && hasKeys(item, ['kind', 'text'])) link(item.text!)
  else if (item.kind === 'object' || item.kind === 'array') {
    if (hasKeys(item, ['kind', 'parts']) && Array.isArray(item.parts) && item.parts.length > 0 && item.parts.length <= width) for (const part of item.parts) link(part)
    else if (hasKeys(item, ['items', 'kind']) && Array.isArray(item.items) && item.items.length > 0 && item.items.length <= width) {
      for (const value of item.items) {
        if (item.kind === 'array') entry(value)
        else {
          if (!Array.isArray(value) || value.length !== 2) invalid()
          const pair = value as readonly Json[]
          entry(pair[0]!); entry(pair[1]!)
        }
      }
    } else invalid()
  } else invalid()
  return {blocks: [...blocks], values: [...values].sort()}
}

function small(value: Json): boolean {
  const pending = [value]
  let size = 0
  while (pending.length && size <= inlineBytes) {
    const value = pending.pop()!
    if (value !== null && typeof value === 'object') {
      for (const key in value) {
        size += key.length + 4
        if (size > inlineBytes || pending.length >= inlineBytes) return false
        pending.push((value as Record<string, Json>)[key]!)
      }
    } else size += typeof value === 'string' ? value.length + 2 : 16
  }
  return size <= inlineBytes && utf8Length(encode(value)) <= inlineBytes
}

// One representation for objects, sequences and strings. Keys anchor object
// pages; values anchor ordered sequence pages. Both leaves and indexes share
// unchanged subtrees instead of retaining a growing flat reference vector.
export function retainDocument(value: Json, memory: ContentWriter, limits: DocumentLimits = documentLimits): Reference {
  validateLimits(limits)
  value = immutable(value)
  if (utf8Length(encode(value)) > limits.bytes) throw new Error('Document byte limit exceeded')
  return retain(value, memory, limits)
}

function retain(value: Json, memory: ContentWriter, limits: DocumentLimits): Reference {
  let entries = 0, nodes = 0
  const count = (value: Json) => {
    if (++entries > limits.entries) throw new Error('Document entry limit exceeded')
    if (value !== null && typeof value === 'object') for (const key in value) {
      if (!Array.isArray(value)) count(key)
      count((value as Record<string, Json>)[key]!)
    }
  }
  count(value)
  const target = memory
  memory = {get: ref => target.get(ref), put: value => {
    if (++nodes > limits.nodes) throw new Error('Document node limit exceeded')
    return target.put(value)
  }}
  const write = (value: Json): Reference => {
    if (small(value)) return memory.put({kind: 'value', value})
    if (typeof value === 'string') return memory.put({kind: 'string', text: retainText(value, memory, limits)})
    if (value === null || typeof value !== 'object') return memory.put({kind: 'value', value})
    const kind: Kind = Array.isArray(value) ? 'array' : 'object'
    const entry = (value: Json): Entry => small(value) ? [0, value] : [1, write(value)]
    const items: readonly Readonly<{item: Item; anchor: string}>[] = Array.isArray(value)
      ? value.map(value => {const item = entry(value); return {item, anchor: digest(encode(item))}})
      : Object.entries(value).map(([key, value]) => ({item: [entry(key), entry(value)], anchor: digest(key)}))
    type Part = Readonly<{ref: Reference; anchor: string}>
    const page = <T>(items: readonly T[], anchor: (item: T) => string, make: (group: readonly T[]) => Reference, depth: number): Part[] => {
      const result: Part[] = []
      let group: T[] = []
      const flush = () => {result.push({ref: make(group), anchor: anchor(group.at(-1)!)}); group = []}
      for (const item of items) {
        group.push(item)
        const fingerprint = depth === 0 ? anchor(item) : digest(String(depth) + ':' + anchor(item))
        if (group.length === width || group.length >= 2 && (parseInt(fingerprint.slice(-4), 16) & 15) === 0) flush()
      }
      if (group.length) flush()
      return result
    }
    let level = page(items, item => item.anchor, group => memory.put({kind, items: group.map(item => item.item)}), 0), depth = 1
    while (level.length > 1) level = page(level, item => item.anchor, group => memory.put({kind, parts: group.map(item => item.ref)}), depth++)
    return level[0]!.ref
  }
  return write(value)
}

function validateLimits(limits: DocumentLimits): void {
  if (![limits.bytes, limits.nodes, limits.entries].every(value => Number.isSafeInteger(value) && value > 0)
    || limits.bytes > documentLimits.bytes || limits.nodes > documentLimits.nodes || limits.entries > documentLimits.entries) throw new Error('Invalid document limits')
}

export async function readDocument(root: Reference, memory: ContentReader, limits: DocumentLimits = documentLimits): Promise<Json> {
  const reader = decodeDocument(root, limits)
  let next = reader.next()
  while (!next.done) next = reader.next(await memory.get(next.value))
  return next.value
}

export function readDocumentSync(root: Reference, get: (ref: string) => Json, limits: DocumentLimits = documentLimits): Json {
  const reader = decodeDocument(root, limits)
  let next = reader.next()
  while (!next.done) next = reader.next(get(next.value))
  return next.value
}

function* decodeDocument(root: Reference, limits: DocumentLimits): Generator<string, Json, Json> {
  validateLimits(limits)
  const active = new Set<string>()
  let bytes = 0, nodes = 0, entries = 0
  const charge = (size: number) => {bytes += size; if (bytes > limits.bytes) throw new Error('Document byte limit exceeded')}
  const item = () => {if (++entries > limits.entries) throw new Error('Document entry limit exceeded')}
  const inline = (value: Json): Json => {
    if (!small(value)) throw new Error('Invalid retained document inline value')
    const count = (value: Json) => {
      item()
      if (value !== null && typeof value === 'object') for (const key in value) {
        if (!Array.isArray(value)) item()
        count((value as Record<string, Json>)[key]!)
      }
    }
    count(value); charge(utf8Length(encode(value)))
    return value
  }
  function* visit<T>(ref: Reference, depth: number, read: (node: Record<string, Json>) => Generator<string, T, Json>): Generator<string, T, Json> {
    if (++nodes > limits.nodes) throw new Error('Document node limit exceeded')
    if (!isReference(ref) || active.has(ref.$ref) || depth > 256) throw new Error('Invalid retained document reference')
    active.add(ref.$ref)
    try {
      const node = yield ref.$ref
      if (!isObject(node)) throw new Error('Invalid retained document node')
      return yield* read(node)
    } finally {active.delete(ref.$ref)}
  }
  function* expand(entry: Json, depth: number): Generator<string, Json, Json> {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid retained document entry')
    if (entry[0] === 0) return inline(entry[1]!)
    if (entry[0] === 1 && isReference(entry[1])) return yield* read(entry[1], depth + 1)
    throw new Error('Invalid retained document entry')
  }
  function* read(ref: Reference, depth: number): Generator<string, Json, Json> {return yield* visit(ref, depth, function* (node) {
    if (node.kind === 'value' && hasKeys(node, ['kind', 'value'])) return inline(node.value!)
    if (node.kind === 'string' && hasKeys(node, ['kind', 'text']) && isReference(node.text!)) {
      const reader = decodeText(node.text, {bytes: limits.bytes - bytes, nodes: Math.max(1, limits.nodes - nodes)})
      let next = reader.next()
      while (!next.done) {
        if (++nodes > limits.nodes) throw new Error('Document node limit exceeded')
        next = reader.next(yield next.value)
      }
      const text = next.value
      item(); charge(utf8Length(encode(text)))
      return text
    }
    const kind = node.kind
    if (kind !== 'array' && kind !== 'object') throw new Error('Invalid retained document node')
    item(); charge(2)
    const values: Json[] = [], pairs: [string, Json][] = [], keys = new Set<string>()
    function* collect(node: Record<string, Json>, depth: number): Generator<string, void, Json> {
      if (node.kind !== kind) throw new Error('Invalid retained document branch')
      if (hasKeys(node, ['kind', 'parts']) && Array.isArray(node.parts) && node.parts.length > 0 && node.parts.length <= width) {
        for (const part of node.parts) yield* visit(part as Reference, depth + 1, node => collect(node, depth + 1))
      } else if (hasKeys(node, ['items', 'kind']) && Array.isArray(node.items) && node.items.length > 0 && node.items.length <= width) {
        for (const entry of node.items) {
          if (kind === 'array') {
            if (values.length) charge(1)
            values.push(yield* expand(entry, depth))
          } else {
            if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid retained document member')
            const key = yield* expand(entry[0]!, depth)
            if (typeof key !== 'string' || keys.has(key)) throw new Error('Invalid retained document member')
            keys.add(key)
            charge(1 + (pairs.length ? 1 : 0))
            pairs.push([key, yield* expand(entry[1]!, depth)])
          }
        }
      } else throw new Error('Invalid retained document node')
    }
    yield* collect(node, depth)
    return kind === 'array' ? values : Object.fromEntries(pairs)
  })}
  return immutable(yield* read(root, 0))
}
