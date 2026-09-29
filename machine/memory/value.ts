import { createHash } from 'node:crypto'

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

// Only snapshots validated and deeply frozen here may be shared by owners.
// Object.freeze supplied by a caller does not establish this invariant.
const snapshots = new WeakSet<object>()

// Reject lossy JSON conversions before a value can authorize an effect.
export function encode(value: unknown): string {
  const seen = new Set<object>(), path: (string | number)[] = []
  const location = () => '$' + path.map(key => `[${JSON.stringify(key)}]`).join('')
  function visit(item: unknown, depth: number): string {
    if (depth > 128) throw new Error(`JSON nesting exceeds 128 levels at ${location()}`)
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return JSON.stringify(item)
    if (typeof item === 'number' && Number.isFinite(item)) return JSON.stringify(item)
    if (typeof item !== 'object' || item === null) throw new Error(`Expected a JSON value at ${location()}; received ${typeof item === 'number' ? 'a non-finite number' : typeof item}. Omit absent object fields or provide an explicit JSON value; undefined is not retained.`)
    if (seen.has(item)) throw new Error(`Cyclic JSON value at ${location()}`)
    seen.add(item)
    let result: string
    if (Array.isArray(item)) {
      if (Reflect.ownKeys(item).length !== item.length + 1) throw new Error(`Expected a dense JSON array at ${location()}`)
      const children: string[] = []
      for (let i = 0; i < item.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(i))
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw new Error(`Expected dense array values at ${location()}[${i}]`)
        path.push(i)
        children.push(visit(descriptor.value, depth + 1))
        path.pop()
      }
      result = `[${children.join(',')}]`
    } else {
      if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
        throw new Error(`Expected a plain JSON object at ${location()}`)
      }
      if (Reflect.ownKeys(item).length !== Object.keys(item).length) throw new Error(`Hidden JSON properties at ${location()}`)
      result = `{${Object.keys(item).sort().map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(item, key)
        if (!descriptor || !('value' in descriptor)) throw new Error(`JSON accessors are not supported at ${location()}[${JSON.stringify(key)}]`)
        path.push(key)
        const value = visit(descriptor.value, depth + 1)
        path.pop()
        return `${JSON.stringify(key)}:${value}`
      }).join(',')}}`
    }
    seen.delete(item)
    return result
  }
  return visit(value, 0)
}

export function immutable<T>(value: T): T {
  if (value !== null && typeof value === 'object' && snapshots.has(value)) return value
  const copy: T = JSON.parse(encode(value))
  function freeze(item: unknown): void {
    if (item !== null && typeof item === 'object') {
      for (const child of Object.values(item)) freeze(child)
      Object.freeze(item)
    }
  }
  freeze(copy)
  if (copy !== null && typeof copy === 'object') snapshots.add(copy)
  return copy
}

export function digest(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

export function address(value: unknown): string {
  return digest(encode(value))
}
