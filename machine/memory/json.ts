export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

// Portable JSON law shared by host values and the isolated code evaluator.
// This factory is intentionally closed: only standard ECMAScript intrinsics,
// no ambient host imports. Each realm owns its validated snapshot cache.
export function jsonCodec() {
  // Only snapshots validated and deeply frozen here may be shared by owners.
  // Object.freeze supplied by a caller does not establish this invariant.
  // Height occupies the upper bits; the low bit marks a subtree requiring
  // lexical reordering before encoding. One weak entry owns both facts.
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
      let height = 0, unordered = 0
      const keys = Array.isArray(item) ? [] : Object.keys(item)
      for (let index = 1; index < keys.length; index++) if (keys[index - 1]! > keys[index]!) unordered = 1
      for (const child of Object.values(item)) {
        const stamp = child !== null && typeof child === 'object' ? snapshots.get(child)! : 0
        height = Math.max(height, 1 + (stamp >> 1))
        unordered |= stamp & 1
      }
      Object.freeze(item)
      snapshots.set(item, height * 2 + unordered)
      return item
    }
    function visit(item: unknown, depth: number): Json | string {
      if (depth > 128) throw new Error(`JSON nesting exceeds 128 levels at ${location()}`)
      if (item === null || typeof item === 'boolean' || typeof item === 'string') return snapshot ? item : JSON.stringify(item)
      if (typeof item === 'number' && Number.isFinite(item)) return snapshot ? (item === 0 ? 0 : item) : JSON.stringify(item)
      if (typeof item !== 'object' || item === null) throw new Error(`Expected a JSON value at ${location()}; received ${typeof item === 'number' ? 'a non-finite number' : typeof item}. Omit absent object fields or provide an explicit JSON value; undefined is not retained.`)
      const stamp = snapshots.get(item)
      if (stamp !== undefined && depth + (stamp >> 1) <= 128) {
        if (snapshot) return item as Json
        if (!(stamp & 1) && !Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON')
          && !Object.getOwnPropertyDescriptor(Array.prototype, 'toJSON')) return JSON.stringify(item)
        // This realm already validated and deeply froze every descendant. The
        // canonical encoder still orders keys and escapes exact JSON strings,
        // without repeating descriptor/prototype/cycle checks for owned data.
        if (Array.isArray(item)) return `[${item.map(child => visit(child, depth + 1)).join(',')}]`
        return `{${Object.keys(item).sort().map(key => `${JSON.stringify(key)}:${visit((item as Record<string, Json>)[key], depth + 1)}`).join(',')}}`
      }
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

  // immutable([...array, item]) without walking a prefix this realm already
  // validated and froze: a growing record stays proportional to what it adds.
  function append<T>(array: readonly T[], item: T): readonly T[] {
    const stamp = snapshots.get(array)
    if (stamp === undefined || !Array.isArray(array)) return immutable([...array, item])
    const element = transform(item, true)
    const child = element !== null && typeof element === 'object' ? snapshots.get(element)! : 0
    const height = Math.max(stamp >> 1, 1 + (child >> 1))
    if (height > 128) throw new Error('JSON nesting exceeds 128 levels at $')
    const next = Object.freeze(array.concat([element]))
    snapshots.set(next, height * 2 + ((stamp | child) & 1))
    return next as readonly T[]
  }

  // JSON.parse creates exclusively owned plain data. Freeze that tree directly
  // instead of copying it through the arbitrary-caller snapshot boundary again.
  // Canonical byte validation remains the retaining owner's responsibility.
  function parse(text: string): Json {
    const value: unknown = JSON.parse(text)
    const own = (item: unknown, depth: number): number => {
      if (depth > 128) throw new Error('JSON nesting exceeds 128 levels')
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Expected a finite JSON number')
      if (item === null || typeof item !== 'object') return 0
      let height = 0, unordered = 0
      const keys = Array.isArray(item) ? [] : Object.keys(item)
      for (let index = 1; index < keys.length; index++) if (keys[index - 1]! > keys[index]!) unordered = 1
      for (const child of Object.values(item)) {
        const stamp = own(child, depth + 1)
        height = Math.max(height, 1 + (stamp >> 1))
        unordered |= stamp & 1
      }
      const stamp = height * 2 + unordered
      Object.freeze(item)
      snapshots.set(item, stamp)
      return stamp
    }
    own(value, 0)
    return value as Json
  }
  return {encode, immutable, append, parse}
}
