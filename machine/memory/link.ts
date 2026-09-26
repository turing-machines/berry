import { address, immutable, type Json } from './value.ts'
import { Memory } from './memory.ts'

export type PendingValue = Readonly<{
  dependencies: readonly string[]
  value: (addresses: ReadonlyMap<string, string>) => Json
}>

// Symbolic dependencies exist only during build. Published memory has one
// canonical representation: values with explicit content references.
export function link(memory: Memory, values: ReadonlyMap<string, PendingValue>, roots: readonly string[]): ReadonlyMap<string, string> {
  const addresses = new Map<string, string>(), pending = new Map<string, Json>(), active = new Set<string>()
  const visit = (name: string): string => {
    if (active.has(name)) throw new Error(`Content dependency cycle: ${name}`)
    const existing = addresses.get(name)
    if (existing !== undefined) return existing
    const node = values.get(name)
    if (!node) throw new Error(`Unresolved content symbol: ${name}`)
    if (active.size >= 128) throw new Error('Content dependency depth exceeds 128 levels')
    if (new Set(node.dependencies).size !== node.dependencies.length) throw new Error('Duplicate content dependency')
    active.add(name)
    const dependencies = new Map(node.dependencies.map(symbol => [symbol, visit(symbol)]))
    const value = immutable(node.value(dependencies)), ref = address(value)
    active.delete(name)
    addresses.set(name, ref)
    pending.set(ref, value)
    return ref
  }
  for (const name of roots) visit(name)
  memory.prepare([...pending.values()]).publish()
  return addresses
}
