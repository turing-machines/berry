import type { Address } from "./address.ts"
import type { Block } from "./block.ts"
import type { Memory } from "./memory.ts"

/** The finite down-set of root, with every target before its referrer. */
export const closure = (memory: Memory, root: Address): readonly Block[] => {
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
  visit(root)
  return Object.freeze(blocks)
}
