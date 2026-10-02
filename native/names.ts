// Source declarations and authored calls resolve the same names. Code bodies
// remain literal, so a local call keeps working after its tools are qualified.
export function resolveName(name: string, names: ReadonlySet<string>, from?: string, external: readonly string[] = []): string {
  if (!name.includes('.') && from?.includes('.')) {
    const local = from.slice(0, from.lastIndexOf('.') + 1) + name
    if (names.has(local)) return local
  }
  if (names.has(name)) return name
  const found = name.includes('.') ? [] : [...names].filter(id => id.split('.').at(-1) === name)
  if (found.length === 1) return found[0]!
  if (found.length) throw new Error(`Ambiguous source reference: ${name}; use ${found.sort().join(' or ')}`)
  if (external.includes(name)) return name
  throw new Error(`Unresolved source reference: ${name}`)
}
