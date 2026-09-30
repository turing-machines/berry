export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Callers supply distinct field names. Compare keys directly: joining them
// with a separator loses the distinction between one field and several fields.
export function hasKeys(value: unknown, keys: readonly string[], optional: readonly string[] = []): boolean {
  return isObject(value) && keys.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => keys.includes(key) || optional.includes(key))
}
