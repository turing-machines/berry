// Stable UTF-16 order, independent of the host's locale. Persisted identities
// must not use localeCompare; it may order the same names differently.
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

// A bounded prefix must not end on the first half of a UTF-16 surrogate pair.
export function textPrefix(text: string, end: number): string {
  const last = text.charCodeAt(end - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end)
}

// Deterministic noncryptographic spreading, not a content identity.
export function hash32(text: string): number {
  return [...text].reduce((n, char) => (n * 31 + char.charCodeAt(0)) >>> 0, 0)
}

// The caller supplies an already bounded name and owns reserving the result.
export function uniqueName(base: string, occupied: ReadonlySet<string>, limit: number): string {
  let name = base
  for (let index = 2; occupied.has(name); index++) {
    const suffix = `_${index}`
    name = base.slice(0, limit - suffix.length) + suffix
  }
  return name
}
