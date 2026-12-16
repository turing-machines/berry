export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Whether two plain JSON-like values are the same value: one value, equal
// scalars, or arrays and objects whose items and fields are the same.
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameValue(item, b[index]))
  if (!isObject(a) || !isObject(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
}

// Callers supply distinct field names. Compare keys directly: joining them
// with a separator loses the distinction between one field and several fields.
export function hasKeys(value: unknown, keys: readonly string[], optional: readonly string[] = []): boolean {
  return isObject(value) && keys.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => keys.includes(key) || optional.includes(key))
}

// Objects merge by field. Arrays, scalars and explicit null replace the prior
// value. Only absence inherits; false, zero and empty containers are values.
export function mergeConfiguration<T>(defaults: T, overrides: T): T {
  if (overrides === undefined) return defaults
  if (!isObject(defaults) || !isObject(overrides)) return overrides
  return Object.fromEntries([...new Set([...Object.keys(defaults), ...Object.keys(overrides)])]
    .map(key => [key, mergeConfiguration(Object.hasOwn(defaults, key) ? defaults[key] : undefined,
      Object.hasOwn(overrides, key) ? overrides[key] : undefined)])) as T
}
