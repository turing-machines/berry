import type { Address } from "./address.ts"
import type { Block } from "./block.ts"
import type { Memory } from "./memory.ts"

/** An undefined step exposes descent work before any postorder value exists. */
function* steps(memory: Pick<Memory, "get">, root: Address): Generator<Block | undefined> {
  const seen = new Set<string>()
  const pending: { block: Block; edge: number }[] = []
  const visit = (address: Address): boolean => {
    const key = address.toString()
    if (seen.has(key)) return false
    seen.add(key)
    const block = memory.get(address)
    if (block === undefined) throw new Error(`closure reaches absent block ${address}`)
    pending.push({ block, edge: 0 })
    return true
  }
  visit(root)
  yield undefined
  while (pending.length > 0) {
    const current = pending.at(-1)!
    const edge = current.block.edges[current.edge++]
    if (edge !== undefined) { if (visit(edge)) yield undefined }
    else {
      pending.pop()
      yield current.block
    }
  }
}

/** The finite down-set of root, with every target before its referrer. */
export function* walk(memory: Pick<Memory, "get">, root: Address): Generator<Block> {
  for (const block of steps(memory, root)) if (block !== undefined) yield block
}

/** Same traversal and verification; the host can yield or cancel during descent,
 * including a deep chain before its first postorder Block can be returned. */
export async function* walkAsync(memory: Pick<Memory, "get">, root: Address, pause: () => Promise<void>): AsyncGenerator<Block> {
  for (const block of steps(memory, root)) {
    if (block === undefined) await pause()
    else yield block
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
