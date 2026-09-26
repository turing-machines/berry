// Stable UTF-16 order, independent of the host's locale. Persisted identities
// must not use localeCompare; it may order the same names differently.
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
