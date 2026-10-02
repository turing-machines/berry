export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

// Portable JSON law shared by host values and the isolated code evaluator.
// This factory is intentionally closed: only standard ECMAScript intrinsics,
// no ambient host imports. Each realm owns its validated snapshot cache.
export function jsonCodec() {
  // Only snapshots validated and deeply frozen here may be shared by owners.
  // Object.freeze supplied by a caller does not establish this invariant.
  const snapshots = new WeakMap<object, number>()

  // Reject lossy JSON conversions before a value can authorize an effect.
  function encode(value: unknown): string {
    return transform(value, false) as string
  }

  // Both representations enforce the same JSON boundary. Snapshots may reuse only
  // our own validated descendants, including their remaining nesting allowance.
  function transform(value: unknown, snapshot: boolean): Json | string {
    const seen = new Set<object>(), path: (string | number)[] = []
    const location = () => '$' + path.map(key => `[${JSON.stringify(key)}]`).join('')
    const freeze = (item: readonly Json[] | {readonly [key: string]: Json}): Json => {
      let height = 0
      for (const child of Object.values(item)) height = Math.max(height,
        1 + (child !== null && typeof child === 'object' ? snapshots.get(child)! : 0))
      Object.freeze(item)
      snapshots.set(item, height)
      return item
    }
    function visit(item: unknown, depth: number): Json | string {
      if (depth > 128) throw new Error(`JSON nesting exceeds 128 levels at ${location()}`)
      if (item === null || typeof item === 'boolean' || typeof item === 'string') return snapshot ? item : JSON.stringify(item)
      if (typeof item === 'number' && Number.isFinite(item)) return snapshot ? (item === 0 ? 0 : item) : JSON.stringify(item)
      if (typeof item !== 'object' || item === null) throw new Error(`Expected a JSON value at ${location()}; received ${typeof item === 'number' ? 'a non-finite number' : typeof item}. Omit absent object fields or provide an explicit JSON value; undefined is not retained.`)
      const height = snapshot ? snapshots.get(item) : undefined
      if (height !== undefined && depth + height <= 128) return item as Json
      if (seen.has(item)) throw new Error(`Cyclic JSON value at ${location()}`)
      seen.add(item)
      let result: Json | string
      if (Array.isArray(item)) {
        if (Reflect.ownKeys(item).length !== item.length + 1) throw new Error(`Expected a dense JSON array at ${location()}`)
        const children: Json[] = []
        for (let i = 0; i < item.length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(item, String(i))
          if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw new Error(`Expected dense array values at ${location()}[${i}]`)
          path.push(i)
          children.push(visit(descriptor.value, depth + 1))
          path.pop()
        }
        result = snapshot ? freeze(children) : `[${children.join(',')}]`
      } else {
        if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
          throw new Error(`Expected a plain JSON object at ${location()}`)
        }
        if (Reflect.ownKeys(item).length !== Object.keys(item).length) throw new Error(`Hidden JSON properties at ${location()}`)
        const entries = Object.keys(item).sort().map(key => {
          const descriptor = Object.getOwnPropertyDescriptor(item, key)
          if (!descriptor || !('value' in descriptor)) throw new Error(`JSON accessors are not supported at ${location()}[${JSON.stringify(key)}]`)
          path.push(key)
          const value = visit(descriptor.value, depth + 1)
          path.pop()
          return [key, value] as const
        })
        result = snapshot ? freeze(Object.fromEntries(entries))
          : `{${entries.map(([key, value]) => `${JSON.stringify(key)}:${value}`).join(',')}}`
      }
      seen.delete(item)
      return result
    }
    return visit(value, 0)
  }

  function immutable<T>(value: T): T {
    return transform(value, true) as T
  }
  return {encode, immutable}
}
