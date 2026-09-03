import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"

export type SourcePart = string | Readonly<{ symbol: string }>

export type SourceUnit = Readonly<{
  symbol: string
  parts: readonly SourcePart[]
}>

export type Source = Readonly<{
  root: string
  units: readonly SourceUnit[]
}>

/** Resolve symbolic references, append the closed graph bottom-up, and return its root. */
export const link = (memory: Memory, source: Source): Address => {
  if (source.root === "") throw new Error("source root is empty")
  const units = new Map<string, SourceUnit>()
  for (const unit of source.units) {
    if (unit.symbol === "") throw new Error("source symbol is empty")
    if (units.has(unit.symbol)) throw new Error(`source symbol occurs twice: ${unit.symbol}`)
    units.set(unit.symbol, unit)
  }
  if (!units.has(source.root)) throw new Error(`root does not name a source unit: ${source.root}`)

  const linked = new Map<string, Address>()
  const active = new Set<string>()
  const encoder = new TextEncoder()

  const unitAt = (symbol: string): SourceUnit => {
    const unit = units.get(symbol)
    if (unit === undefined) throw new Error(`unresolved symbol: ${symbol}`)
    return unit
  }

  const visit = (symbol: string): Address => {
    const standing = linked.get(symbol)
    if (standing !== undefined) return standing
    if (active.has(symbol)) throw new Error(`content-addressed graph cannot contain a reference cycle at ${symbol}`)
    active.add(symbol)
    const unit = unitAt(symbol)
    const targets = unit.parts.flatMap((part) => typeof part === "string" ? [] : [visit(part.symbol)])
    const edges = [...new Map(targets.map((target) => [target.toString(), target])).values()].sort(Address.compare)
    const text = unit.parts.map((part) => typeof part === "string" ? part : visit(part.symbol).toString()).join("")
    const address = memory.append(encoder.encode(text), edges)
    active.delete(symbol)
    linked.set(symbol, address)
    return address
  }

  return visit(source.root)
}
