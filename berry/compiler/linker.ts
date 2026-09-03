import type { ObjectProgram, ObjectUnit } from "./compiler.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { encodeCode, type CodePart } from "../processor/code.ts"

/** Resolve every source symbol, erase it, and export the root closure. */
export const link = (memory: Memory, program: ObjectProgram): Bundle => {
  const linked = new Map<string, Address>()
  const active = new Set<string>()

  const unitAt = (symbol: string): ObjectUnit => {
    const unit = program.units.get(symbol)
    if (unit === undefined) throw new Error(`unresolved symbol: ${symbol}`)
    return unit
  }

  const visit = (symbol: string): Address => {
    const standing = linked.get(symbol)
    if (standing !== undefined) return standing
    if (active.has(symbol)) throw new Error(`content-addressed code cannot contain a reference cycle at ${symbol}`)
    active.add(symbol)
    const unit = unitAt(symbol)
    const targets = unit.parts.flatMap((part) => part.kind === "relocation" ? [visit(part.symbol)] : [])
    const edges = [...new Map(targets.map((target) => [target.toString(), target])).values()].sort(Address.compare)
    const parts: CodePart[] = unit.parts.map((part) => part.kind === "text"
      ? { kind: "text", bytes: part.bytes }
      : { kind: "reference", address: linked.get(part.symbol) as Address })
    const address = memory.append(encodeCode(parts, edges), edges)
    active.delete(symbol)
    linked.set(symbol, address)
    return address
  }

  const root = visit(program.entry)
  return exportBundle(memory, root)
}
