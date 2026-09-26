import { hasKeys } from '../../utils/object.ts'
import { Memory, reference } from './memory.ts'
import { address, encode, type Json } from './value.ts'

export type BundleLimits = Readonly<{ bytes: number; values: number }>
export const bundleLimits: BundleLimits = Object.freeze({ bytes: 64 * 1024 * 1024, values: 100_000 })

// Transport framing does not reduce the per-value JSON depth allowance.
function encodeBundle(root: string, values: readonly Json[]): string {
  return `{"root":${encode(root)},"values":[${values.map(value => encode(value)).join(',')}],"version":1}`
}

function limits(value: BundleLimits): void {
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 1
    || !Number.isSafeInteger(value.values) || value.values < 1) throw new Error('Invalid bundle limits')
}

export function exportBundle(memory: Memory, root: string, allowance: BundleLimits = bundleLimits): Uint8Array {
  limits(allowance)
  reference(root)
  const refs = memory.closure(root)
  if (refs.length > allowance.values) throw new Error('Bundle value limit exceeded')
  const bytes = new TextEncoder().encode(encodeBundle(root, refs.map(ref => memory.get(ref))))
  if (bytes.byteLength > allowance.bytes) throw new Error('Bundle byte limit exceeded')
  return bytes
}

export function importBundle(bytes: Uint8Array, allowance: BundleLimits = bundleLimits): Readonly<{ memory: Memory; root: string }> {
  limits(allowance)
  if (!bytes.byteLength || bytes.byteLength > allowance.bytes) throw new Error('Bundle byte limit exceeded')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const value = JSON.parse(text) as { version: number; root: string; values: Json[] }
  if (!value || !hasKeys(value, ['root', 'values', 'version'])
    || value.version !== 1 || typeof value.root !== 'string' || !Array.isArray(value.values)
    || !value.values.length || value.values.length > allowance.values) throw new Error('Invalid canonical bundle')
  reference(value.root)
  if (encodeBundle(value.root, value.values) !== text) throw new Error('Invalid canonical bundle')
  const refs = value.values.map(address)
  if (new Set(refs).size !== refs.length) throw new Error('Bundle repeats a value')
  const memory = new Memory()
  memory.prepare(value.values).publish()
  const expected = memory.closure(value.root)
  if (expected.length !== refs.length || expected.some((ref, index) => ref !== refs[index])) {
    throw new Error('Bundle must contain exactly the root closure in canonical order')
  }
  return Object.freeze({ memory, root: value.root })
}
