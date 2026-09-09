import type { Address } from "./address.ts"
import type { Block } from "./block.ts"
import type { Memory } from "./memory.ts"

/** The finite down-set of root, with every target before its referrer. */
export function* walk(memory: Pick<Memory, "get">, root: Address): Generator<Block> {
  const seen = new Set<string>()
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
      yield current.block
    }
  }
}

export const closure = (memory: Pick<Memory, "get">, root: Address): readonly Block[] => Object.freeze([...walk(memory, root)])

/** Reachability difference, not deletion or semantic comparison. */
export const difference = (memory: Pick<Memory, "get">, before: Address, after: Address): Readonly<{ added: readonly Address[]; removed: readonly Address[] }> => {
  const left = new Map([...walk(memory, before)].map(block => [block.address.toString(), block.address]))
  const right = new Map([...walk(memory, after)].map(block => [block.address.toString(), block.address]))
  return Object.freeze({
    added: Object.freeze([...right].filter(([key]) => !left.has(key)).map(([, address]) => address)),
    removed: Object.freeze([...left].filter(([key]) => !right.has(key)).map(([, address]) => address)),
  })
}

/** Reverse edges exist relative to an explicit root, never to enumerated storage. */
export function* referrers(memory: Pick<Memory, "get">, root: Address, target: Address): Generator<Address> {
  for (const block of walk(memory, root)) if (block.edges.some(edge => edge.equals(target))) yield block.address
}
