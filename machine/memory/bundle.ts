import { Memory, reference, references } from './memory.ts'
import {closure} from './closure.ts'
import { address, encode, immutable, type Json } from './value.ts'
import {decodeUtf8} from '../../utils/utf8.ts'

export type BundleLimits = Readonly<{ bytes: number; values: number }>
export const bundleLimits: BundleLimits = Object.freeze({ bytes: 64 * 1024 * 1024, values: 100_000 })

// One encoder serves synchronous builders and asynchronous durable readers.
// Transport framing does not reduce the per-value JSON depth allowance.
export class BundleEncoder {
  readonly #root: string
  readonly #limits: BundleLimits
  #state: 'new' | 'values' | 'closed' = 'new'
  #values = 0
  #bytes = 0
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
    const bytes = new TextEncoder().encode(encode(value))
    this.measureValue(bytes.byteLength)
    if (this.#values === 1) return bytes
    const chunk = new Uint8Array(bytes.length + 1)
    chunk[0] = 44; chunk.set(bytes, 1)
    return chunk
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
    return this.#chunk('],"version":1}')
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

function* encodeBundle(root: string, values: Iterable<Json>, allowance: BundleLimits): IterableIterator<Uint8Array> {
  const encoder = new BundleEncoder(root, allowance)
  yield encoder.start()
  for (const value of values) yield encoder.write(value)
  yield encoder.end()
}

export function validateBundleLimits(value: BundleLimits): void {
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 1
    || !Number.isSafeInteger(value.values) || value.values < 1) throw new Error('Invalid bundle limits')
}

export function* streamBundle(memory: Memory, root: string, allowance: BundleLimits = bundleLimits): IterableIterator<Uint8Array> {
  function* values() {
    for (const ref of memory.closure(root, allowance.values)) yield memory.get(ref)
  }
  yield* encodeBundle(root, values(), allowance)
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

export function importBundle(bytes: Uint8Array, allowance: BundleLimits = bundleLimits): Readonly<{ memory: Memory; root: string }> {
  const reader = new BundleReader(allowance)
  const values = reader.write(bytes)
  const root = reader.finish(), memory = new Memory()
  memory.prepare(values.map(item => item.value)).publish()
  return Object.freeze({memory, root})
}

type Value = Readonly<{ref: string; value: Json; bytes: Uint8Array}>

// Decode the existing canonical bundle a value at a time. Callers must keep
// received values private until finish validates the complete closure and EOF.
export class BundleReader {
  readonly #limits: BundleLimits
  readonly #edges = new Map<string, readonly string[]>()
  #state: 'header' | 'values' | 'suffix' | 'closed' = 'header'
  #root = ''
  #bytes = 0
  #parts: Uint8Array[] = []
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
        } else if (!',"version":1}'.startsWith(this.#framing)) throw new Error('Invalid canonical bundle ending')
        start = i + 1
        continue
      }
      if (!this.#quoted && this.#depth === 0 && (byte === 44 || byte === 93)) {
        this.#append(chunk.subarray(start, i))
        const bytes = new Uint8Array(this.#length)
        let offset = 0
        for (const part of this.#parts) {bytes.set(part, offset); offset += part.length}
        const text = decodeUtf8(bytes)
        const value = JSON.parse(text) as Json
        if (encode(value) !== text) throw new Error('Invalid canonical bundle value')
        const ref = address(value)
        if (this.#edges.has(ref)) throw new Error('Bundle repeats a value')
        if (this.#edges.size >= this.#limits.values) throw new Error('Invalid canonical bundle: value limit exceeded')
        this.#edges.set(ref, references(value))
        values.push({ref, value, bytes})
        this.#parts = []; this.#length = 0; start = i + 1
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
    if (this.#state !== 'suffix' || this.#framing !== ',"version":1}') throw new Error('Incomplete canonical bundle')
    const order = this.#edges.keys()
    for (const ref of closure(this.#root, ref => {
      const edges = this.#edges.get(ref)
      if (!edges) throw new Error(`Unresolved content reference: ${ref}`)
      return edges
    }, this.#limits.values)) {
      if (order.next().value !== ref) throw new Error('Bundle must contain exactly the root closure in canonical order')
    }
    if (!order.next().done) throw new Error('Bundle has values outside its root closure')
    this.#state = 'closed'
    this.#edges.clear()
    return this.#root
  }

  #append(bytes: Uint8Array): void {
    if (bytes.length) {this.#parts.push(new Uint8Array(bytes)); this.#length += bytes.length}
  }
}
