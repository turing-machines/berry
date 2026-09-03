import type { Address } from "./memory/address.ts"
import type { Memory } from "./memory/memory.ts"

export type SourcePart = string | Readonly<{ symbol: string }>

export type Source = Readonly<{
  root: string
  units: ReadonlyMap<string, readonly SourcePart[]>
}>

/** Resolve symbolic references, append the closed graph bottom-up, and return its root. */
export const link = (memory: Memory, source: Source): Address => {
  const linked = new Map<string, Address>()
  const active = new Set<string>()
  const encoder = new TextEncoder()

  const visit = (symbol: string): Address => {
    const standing = linked.get(symbol)
    if (standing !== undefined) return standing
    if (active.has(symbol)) throw new Error(`content-addressed graph cannot contain a reference cycle at ${symbol}`)
    active.add(symbol)
    const parts = source.units.get(symbol)
    if (parts === undefined) throw new Error(`unresolved symbol: ${symbol}`)
    const edges: Address[] = []
    const text = parts.map((part) => {
      if (typeof part === "string") return part
      const address = visit(part.symbol)
      edges.push(address)
      return address.toString()
    }).join("")
    const address = memory.append(encoder.encode(text), edges)
    active.delete(symbol)
    linked.set(symbol, address)
    return address
  }

  return visit(source.root)
}
