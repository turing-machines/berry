import {Memory} from './memory.ts'
import {reference} from './reference.ts'
import {closure} from './closure.ts'
import {address, encode, immutable, parse, EncodedValue, type Json} from './value.ts'
import {decodeUtf8, utf8Length} from '../../utils/utf8.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {documentLinks, documentReferences, packDocument, validateBlock, validateStoredValue, type StoredValue} from './document.ts'

export type BundleLimits = Readonly<{ bytes: number; values: number; expandedBytes?: number }>
export const bundleLimits: BundleLimits = Object.freeze({ bytes: 64 * 1024 * 1024, values: 100_000 })

// One encoder serves synchronous builders and asynchronous durable readers.
// Transport framing does not reduce the per-value JSON depth allowance.
export class BundleEncoder {
  readonly #root: string
  readonly #limits: BundleLimits
  #state: 'new' | 'values' | 'closed' = 'new'
  #values = 0
  #bytes = 0
  #expanded = 0
  readonly #blocks = new Set<string>()
  constructor(root: string, allowance: BundleLimits = bundleLimits) {
    reference(root)
    validateBundleLimits(allowance)
    this.#root = root
    this.#limits = immutable(allowance)
  }
  start(): Uint8Array {
    if (this.#state !== 'new') throw new Error('Bundle encoding already started')
    this.#state = 'values'
    return this.#chunk(`{"root":${encode(this.#root)},"values":[`)
  }
  write(value: Json): Uint8Array {
    const blocks = new Map<string, Json>(), prepared = new EncodedValue(value)
    const stored = packDocument(prepared, (ref, block) => blocks.set(ref, block))
    return this.writePacked(prepared.ref, stored, ref => blocks.get(ref)!)
  }
  writePacked(ref: string, stored: StoredValue, get: (ref: string) => Json): Uint8Array {
    const blocks: Json[] = []
    for (const block of this.selectBlocks(stored, ref => documentLinks(get(ref)).blocks)) blocks.push(get(block))
    return this.writeEntry(ref, stored, blocks)
  }
  selectBlocks(stored: StoredValue, links: (ref: string) => readonly string[]): readonly string[] {
    return [...closure(stored.root.$ref, ref => this.#blocks.has(ref) ? [] : links(ref).toSorted())].filter(ref => !this.#blocks.has(ref))
  }
  writeEntry(ref: string, stored: StoredValue, blocks: readonly Json[]): Uint8Array {
    reference(ref); validateStoredValue(stored)
    const bytes = new TextEncoder().encode(encode({ref, ...stored, blocks}))
    this.#measure(stored, bytes.byteLength)
    for (const block of blocks) this.#blocks.add(address(block))
    if (this.#values === 1) return bytes
    const chunk = new Uint8Array(bytes.length + 1)
    chunk[0] = 44; chunk.set(bytes, 1)
    return chunk
  }
  measureEntry(ref: string, stored: StoredValue, blocks: ReadonlyMap<string, number>): void {
    const framing = utf8Length(encode({ref, ...stored, blocks: []}))
    this.#measure(stored, framing + [...blocks.values()].reduce((sum, bytes) => sum + bytes, 0) + Math.max(0, blocks.size - 1))
    for (const ref of blocks.keys()) this.#blocks.add(ref)
  }
  #measure(stored: StoredValue, bytes: number): void {
    this.#expanded += stored.bytes
    if (this.#expanded > expandedLimit(this.#limits)) throw new Error('Bundle expanded byte limit exceeded')
    this.measureValue(bytes)
  }
  // Size admission uses the same framing and counters as byte production.
  measureValue(bytes: number): void {
    if (this.#state !== 'values') throw new Error('Bundle encoding is not open')
    if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error('Invalid encoded value size')
    if (++this.#values > this.#limits.values) throw new Error('Invalid canonical bundle: value limit exceeded')
    this.#account(bytes + (this.#values === 1 ? 0 : 1))
  }
  end(): Uint8Array {
    if (this.#state !== 'values' || this.#values === 0) throw new Error('Bundle encoding has no values or is closed')
    this.#state = 'closed'
    return this.#chunk('],"version":2}')
  }
  #chunk(text: string): Uint8Array {
    const chunk = new TextEncoder().encode(text)
    this.#account(chunk.byteLength)
    return chunk
  }
  #account(bytes: number): void {
    this.#bytes += bytes
    if (this.#bytes > this.#limits.bytes) throw new Error(`Bundle byte limit exceeded: requires at least ${this.#bytes} bytes; allowance is ${this.#limits.bytes}`)
  }
}

export function validateBundleLimits(value: BundleLimits): void {
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 1
    || !Number.isSafeInteger(value.values) || value.values < 1
    || !Number.isSafeInteger(expandedLimit(value)) || expandedLimit(value) < 1) throw new Error('Invalid bundle limits')
}

function expandedLimit(value: BundleLimits): number {return value.expandedBytes ?? Math.max(value.bytes, bundleLimits.bytes) * 32}

export function* streamBundle(memory: Memory, root: string, allowance: BundleLimits = bundleLimits): IterableIterator<Uint8Array> {
  const encoder = new BundleEncoder(root, allowance)
  yield encoder.start()
  for (const ref of memory.closure(root, allowance.values)) yield encoder.writePacked(ref, memory.stored(ref), ref => memory.block(ref))
  yield encoder.end()
}

export function exportBundle(memory: Memory, root: string, allowance: BundleLimits = bundleLimits): Uint8Array {
  const chunks = [...streamBundle(memory, root, allowance)]
  return collectBundle(chunks)
}

export function collectBundle(chunks: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

// A canonical bundle names its root in its header, readable without its values.
export function bundleRoot(bytes: Uint8Array): string {
  const match = /^\{"root":"(sha256:[a-f0-9]{64})","values":\[/.exec(String.fromCharCode(...bytes.subarray(0, 92)))
  if (!match) throw new Error('Invalid canonical bundle header')
  return match[1]!
}

export function importBundle(bytes: Uint8Array, allowance: BundleLimits = bundleLimits): Readonly<{ memory: Memory; root: string }> {
  const reader = new BundleReader(allowance)
  const entries = reader.write(bytes)
  const root = reader.finish(), memory = new Memory()
  memory.admitPacked(new Map(entries.map(item => [item.ref, item.stored])),
    new Map(entries.flatMap(item => item.blocks.map(block => [block.ref, block.value] as const))))
  return Object.freeze({memory, root})
}

type Block = Readonly<{ref: string; value: Json; bytes: Uint8Array}>
type Value = Readonly<{ref: string; stored: StoredValue; blocks: readonly Block[]}>

// Framing and closure validation retain only descriptors and shared page links.
// Callers keep payloads private and verify logical hashes before publishing.
export class BundleReader {
  readonly #limits: BundleLimits
  readonly #values = new Map<string, StoredValue>()
  readonly #blocks = new Map<string, ReturnType<typeof documentLinks>>()
  #state: 'header' | 'values' | 'suffix' | 'closed' = 'header'
  #root = ''
  #bytes = 0
  #expanded = 0
  #buffer = new Uint8Array(4096)
  #length = 0
  #depth = 0
  #quoted = false
  #escaped = false
  #framing = ''

  constructor(limits: BundleLimits = bundleLimits) {validateBundleLimits(limits); this.#limits = {...limits}}

  write(chunk: Uint8Array): readonly Value[] {
    if (this.#state === 'closed') throw new Error('Bundle reader is closed')
    this.#bytes += chunk.length
    if (this.#bytes > this.#limits.bytes) throw new Error('Bundle byte limit exceeded')
    const values: Value[] = []
    let start = 0
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i]!
      if (this.#state !== 'values') {
        this.#framing += String.fromCharCode(byte)
        if (this.#state === 'header') {
          if (this.#framing.length > 93) throw new Error('Invalid canonical bundle header')
          if (byte === 91) {
            const match = /^\{"root":"(sha256:[a-f0-9]{64})","values":\[$/.exec(this.#framing)
            if (!match) throw new Error('Invalid canonical bundle header')
            this.#root = match[1]!; reference(this.#root)
            this.#state = 'values'; this.#framing = ''
          }
        } else if (!',"version":2}'.startsWith(this.#framing)) throw new Error('Invalid canonical bundle ending')
        start = i + 1
        continue
      }
      if (!this.#quoted && this.#depth === 0 && (byte === 44 || byte === 93)) {
        this.#append(chunk.subarray(start, i))
        const bytes = this.#buffer.subarray(0, this.#length)
        const text = decodeUtf8(bytes)
        const value = parse(text)
        if (encode(value) !== text) throw new Error('Invalid canonical bundle value')
        values.push(this.#value(value))
        this.#length = 0; start = i + 1
        if (byte === 93) this.#state = 'suffix'
      } else if (this.#quoted) {
        if (this.#escaped) this.#escaped = false
        else if (byte === 92) this.#escaped = true
        else if (byte === 34) this.#quoted = false
      } else {
        if (byte === 34) this.#quoted = true
        else if (byte === 91 || byte === 123) this.#depth++
        else if (byte === 93 || byte === 125) this.#depth--
        if (this.#depth < 0 || this.#depth > 129) throw new Error('Invalid bundle value nesting')
      }
    }
    if (this.#state === 'values') this.#append(chunk.subarray(start))
    return values
  }

  finish(): string {
    if (this.#state !== 'suffix' || this.#framing !== ',"version":2}') throw new Error('Incomplete canonical bundle')
    const order = this.#values.keys()
    for (const ref of closure(this.#root, ref => {
      const value = this.#values.get(ref)
      if (!value) throw new Error(`Unresolved content reference: ${ref}`)
      return documentReferences(value.root.$ref, ref => this.#blocks.get(ref)!)
    }, this.#limits.values)) {
      if (order.next().value !== ref) throw new Error('Bundle must contain exactly the root closure in canonical order')
    }
    if (!order.next().done) throw new Error('Bundle has values outside its root closure')
    this.#state = 'closed'
    this.#values.clear(); this.#blocks.clear()
    return this.#root
  }

  #append(bytes: Uint8Array): void {
    const size = this.#length + bytes.length
    if (size > this.#buffer.length) {
      const buffer = new Uint8Array(Math.min(this.#limits.bytes, Math.max(size, this.#buffer.length * 2)))
      buffer.set(this.#buffer.subarray(0, this.#length)); this.#buffer = buffer
    }
    this.#buffer.set(bytes, this.#length); this.#length = size
  }

  #value(value: Json): Value {
    if (!isObject(value) || !hasKeys(value, ['blocks', 'bytes', 'ref', 'root']) || typeof value.ref !== 'string'
      || !Array.isArray(value.blocks)) throw new Error('Invalid canonical packed value')
    const {ref, blocks: supplied, ...stored} = value
    reference(ref); validateStoredValue(stored)
    if (this.#values.has(ref)) throw new Error('Bundle repeats a value')
    if (this.#values.size >= this.#limits.values) throw new Error('Invalid canonical bundle: value limit exceeded')
    this.#expanded += stored.bytes
    if (this.#expanded > expandedLimit(this.#limits)) throw new Error('Bundle expanded byte limit exceeded')
    const blocks: Block[] = [], links = new Map<string, ReturnType<typeof documentLinks>>()
    for (const value of supplied) {
      const ref = address(value)
      if (this.#blocks.has(ref) || links.has(ref)) throw new Error('Bundle repeats a content block')
      links.set(ref, validateBlock(ref, value))
      blocks.push({ref, value, bytes: new TextEncoder().encode(encode(value))})
    }
    const order = links.keys()
    for (const ref of closure(stored.root.$ref, ref => {
      if (this.#blocks.has(ref)) return []
      const item = links.get(ref)
      if (!item) throw new Error('Bundle is missing a content block')
      return item.blocks.toSorted()
    })) if (!this.#blocks.has(ref) && order.next().value !== ref) throw new Error('Bundle content pages are not canonical')
    if (!order.next().done) throw new Error('Bundle has content outside its value')
    for (const [ref, item] of links) this.#blocks.set(ref, item)
    this.#values.set(ref, stored)
    return {ref, stored, blocks}
  }
}
