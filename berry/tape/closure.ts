import type { Hash } from "./hash.ts"
import type { Block, Draft } from "./block.ts"
import { idOf } from "./block.ts"

/**
 * THE CLOSURE: the reach of a set of names — a subgraph of the record
 * graph. The graph is the tape's own: every record names its parents (the
 * closure law lays them, tape/block.ts), so the closure is a derivation of
 * the MEDIUM — never the processor's, never a chain's. One reader, one
 * walk, and the laws a bundle meets at any endpoint: ONE root (rootsOf),
 * leaves before roots (closureOf's order). Cuts (closures) form a lattice
 * under union and intersection (Mattern); tips and closures are inverse
 * isomorphisms between finite cuts and finite antichains (the report's
 * T3), so the queries below are one walk each, no state.
 */

/** The reader of decoded records — what every derivation over the tape
 * is handed: an address answers its block, or nothing. Nothing is a leaf
 * or a name this tape never held — never a hole under a reachable name. */
export type BlockReader = (hash: Hash) => Block | undefined

/** The reach in COMMIT ORDER — leaves before roots: every record after
 * the parents it lays, a post-order over the parent edges walked with an
 * explicit stack (a trajectory is as deep as the tape is long). A parent
 * that reads as no record — a chunk-tree leaf — is a terminal edge. With
 * `below`, the walk stops at those names (they and what lies under them
 * are not entered): the relative history above a base. */
export const closureOf = (read: BlockReader, roots: readonly Hash[], below: ReadonlySet<Hash> = new Set()): readonly Block[] => {
  const out: Block[] = []
  const seen = new Set<Hash>()
  const stack: { block: Block; next: number }[] = []
  const enter = (hash: Hash): void => {
    if (seen.has(hash) || below.has(hash)) return
    seen.add(hash)
    const block = read(hash)
    if (block !== undefined) stack.push({ block, next: 0 })
  }
  for (const root of roots) {
    enter(root)
    while (stack.length > 0) {
      const frame = stack[stack.length - 1] as { block: Block; next: number }
      const parent = frame.block.parents[frame.next]
      if (parent !== undefined) {
        frame.next += 1
        enter(parent)
      } else {
        stack.pop()
        out.push(frame.block)
      }
    }
  }
  return out
}

/** The reach as the SET of record addresses one root holds. */
export const reach = (read: BlockReader, root: Hash): ReadonlySet<Hash> => new Set(closureOf(read, [root]).map((block) => block.id))

/** The tips of a set of names: those no record of the set's closure names
 * as a parent — the antichain that determines the cut (T3). */
export const tips = (read: BlockReader, names: readonly Hash[]): readonly Hash[] => {
  const named = new Set<Hash>()
  for (const block of closureOf(read, names)) for (const parent of block.parents) named.add(parent)
  const out: Hash[] = []
  for (const name of names) if (!named.has(name) && !out.includes(name)) out.push(name)
  return out
}

/** The range base..head — the relative history: the records of the
 * closure of `head` that lie above the closure of `base` (git's notation),
 * in commit order. Lossless for the medium, the window's address space. */
export const range = (read: BlockReader, base: readonly Hash[], head: readonly Hash[]): readonly Block[] => {
  const below = new Set<Hash>()
  for (const block of closureOf(read, base)) below.add(block.id)
  for (const name of base) below.add(name)
  return closureOf(read, head, below)
}

/** The meet of two names — the tips of their common past (the merge base;
 * several when histories criss-cross: an antichain, never a single node). */
export const meet = (read: BlockReader, a: Hash, b: Hash): readonly Hash[] => {
  const ofA = reach(read, a)
  const common = [...reach(read, b)].filter((name) => ofA.has(name))
  return tips(read, common)
}

/** The closure law at an endpoint, stated once: a bundle is ONE closure
 * — one root, the record no other record in the bundle names as a
 * parent; the rest stand beneath it. Answers the roots' positions, so a
 * refusal can name them. */
export const rootsOf = (drafts: readonly Draft[]): readonly number[] => {
  const named = new Set<string>()
  for (const draft of drafts) for (const parent of draft.parents) named.add(parent as string)
  return drafts.flatMap((draft, at) => (named.has(idOf(draft) as string) ? [] : [at]))
}
