import { Address } from "./address.ts"
import type { Block } from "./block.ts"
import type { Memory } from "./memory.ts"

export type Closure = Readonly<{
  roots: readonly Address[]
  blocks: readonly Block[]
}>

/** The finite down-set of roots, with every target before its referrer. */
export const closure = (memory: Memory, roots: Iterable<Address>): Closure => {
  const named = [...new Map([...roots].map((root) => [root.toString(), root])).values()].sort(Address.compare)
  const seen = new Set<string>()
  const blocks: Block[] = []
  const visit = (address: Address): void => {
    const key = address.toString()
    if (seen.has(key)) return
    seen.add(key)
    const block = memory.get(address)
    if (block === undefined) throw new Error(`closure reaches absent block ${address}`)
    for (const edge of block.edges) visit(edge)
    blocks.push(block)
  }
  for (const root of named) visit(root)
  return Object.freeze({ roots: Object.freeze(named), blocks: Object.freeze(blocks) })
}
