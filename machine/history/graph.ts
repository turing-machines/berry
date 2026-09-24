import type { Address } from "./address.ts"
import type { Block } from "./block.ts"

export type Reader = Readonly<{ get(address: Address): Block | undefined }>

/** The finite down-set of a root, every target before its referrer. The stack is explicit,
 * so a long chain is not bounded by the language's call stack. */
export function* walk(reader: Reader, root: Address): Generator<Block> {
  const seen = new Set<string>()
  const pending: { block: Block; edge: number }[] = []
  const visit = (address: Address): void => {
    const key = address.toString()
    if (seen.has(key)) return
    seen.add(key)
    const block = reader.get(address)
    if (block === undefined) throw new Error(`the closure reaches absent block ${address}`)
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

export const closure = (reader: Reader, root: Address): readonly Block[] => Object.freeze([...walk(reader, root)])

/** Reachability difference between two roots: what only one of them reaches. Never deletion. */
export const difference = (reader: Reader, before: Address, after: Address): Readonly<{ added: readonly Address[]; removed: readonly Address[] }> => {
  const left = new Map([...walk(reader, before)].map(block => [block.address.toString(), block.address]))
  const right = new Map([...walk(reader, after)].map(block => [block.address.toString(), block.address]))
  return Object.freeze({
    added: Object.freeze([...right].filter(([key]) => !left.has(key)).map(([, address]) => address)),
    removed: Object.freeze([...left].filter(([key]) => !right.has(key)).map(([, address]) => address)),
  })
}

/** The blocks within a root's closure whose edges contain the target. Relative to a root, never to storage. */
export function* referrers(reader: Reader, root: Address, target: Address): Generator<Address> {
  for (const block of walk(reader, root)) if (block.edges.some(edge => edge.equals(target))) yield block.address
}
