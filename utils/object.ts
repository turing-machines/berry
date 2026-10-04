export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
