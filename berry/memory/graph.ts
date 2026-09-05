import type { Address } from "./address.ts"
import type { Block } from "./block.ts"
import type { Memory } from "./memory.ts"

/** The finite down-set of root, with every target before its referrer. */
export const closure = (memory: Pick<Memory, "get">, root: Address): readonly Block[] => {
  const seen = new Set<string>()
  const blocks: Block[] = []
  const pending: { block: Block; edge: number }[] = []
  const visit = (address: Address): void => {
    const key = address.toString()
    if (seen.has(key)) return
    seen.add(key)
    const block = memory.get(address)
    if (block === undefined) throw new Error(`closure reaches absent block ${address}`)
    pending.push({ block, edge: 0 })
  }
  visit(root)
  while (pending.length > 0) {
    const current = pending.at(-1)!
    const edge = current.block.edges[current.edge++]
    if (edge !== undefined) visit(edge)
    else {
      pending.pop()
      blocks.push(current.block)
    }
  }
  return Object.freeze(blocks)
}
