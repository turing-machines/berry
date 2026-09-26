import { hasKeys } from '../../utils/object.ts'
import { Memory, reference } from './memory.ts'
import { encode, immutable, type Json } from './value.ts'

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
    if (this.#state !== 'values') throw new Error('Bundle encoding is not open')
    if (++this.#values > this.#limits.values) throw new Error('Bundle value limit exceeded')
    return this.#chunk((this.#values === 1 ? '' : ',') + encode(value))
  }
  end(): Uint8Array {
    if (this.#state !== 'values' || this.#values === 0) throw new Error('Bundle encoding has no values or is closed')
    this.#state = 'closed'
    return this.#chunk('],"version":1}')
  }
  #chunk(text: string): Uint8Array {
    const chunk = new TextEncoder().encode(text)
    this.#bytes += chunk.byteLength
    if (this.#bytes > this.#limits.bytes) throw new Error('Bundle byte limit exceeded')
    return chunk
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
  validateBundleLimits(allowance)
  if (!bytes.byteLength || bytes.byteLength > allowance.bytes) throw new Error('Bundle byte limit exceeded')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const value = JSON.parse(text) as { version: number; root: string; values: Json[] }
  if (!value || !hasKeys(value, ['root', 'values', 'version'])
    || value.version !== 1 || typeof value.root !== 'string' || !Array.isArray(value.values)
    || !value.values.length || value.values.length > allowance.values) throw new Error('Invalid canonical bundle')
  reference(value.root)
  let offset = 0
  for (const chunk of encodeBundle(value.root, value.values, allowance)) {
    if (!chunk.every((byte, index) => bytes[offset + index] === byte)) throw new Error('Invalid canonical bundle')
    offset += chunk.length
  }
  if (offset !== bytes.length) throw new Error('Invalid canonical bundle')
  const memory = new Memory(), prepared = memory.prepare(value.values)
  const refs = prepared.refs
  if (new Set(refs).size !== refs.length) throw new Error('Bundle repeats a value')
  prepared.publish()
  const expected = [...memory.closure(value.root)]
  if (expected.length !== refs.length || expected.some((ref, index) => ref !== refs[index])) {
    throw new Error('Bundle must contain exactly the root closure in canonical order')
  }
  return Object.freeze({ memory, root: value.root })
}
