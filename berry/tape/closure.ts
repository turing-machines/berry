import type { Hash } from "./hash.ts"
import type { Tape } from "./tape.ts"
import type { Block, Draft } from "./block.ts"
import { decodeBlock, idOf } from "./block.ts"

/**
 * THE CLOSURE (§2.1, §8): the unit of exchange — the reach of one root,
 * a subgraph of the record graph. The graph is the tape's own: every
 * record names its parents (the referential closure law lays them, tape/block.ts),
 * so the closure is a derivation of the MEDIUM — never the processor's,
 * never a chain's — and it lives beside the record, as the legacy kept
 * its graph beside its block. One reader, one walk, and the laws a
 * bundle meets at any endpoint: ONE root (rootsOf), every tape edge
 * standing (tapeEdges), leaves before roots (closureOf's order).
 */

/** The reader of decoded records — what every derivation over the tape
 * is handed: an address answers its block, or nothing. Absence is a
 * hole, and every reader is total against it (§9): a blob edge into
 * the blob store, a record behind the watermark. */
export type BlockReader = (hash: Hash) => Block | undefined

/** The decode memo's bound: enough for any working window; misses re-decode. */
const DECODED = 4096

/** The tape's decoded reader, the one decode memo: the bytes behind an
 * address are immutable (§2.1), so a cached decode can never be wrong —
 * only absent. Absence is never cached: an address unknown now may commit
 * later. The processor, the monitor's programs and the kit all read
 * through this. */
export const readerOf = (tape: Pick<Tape, "read">): BlockReader => {
  const held = new Map<string, Block>()
  return (hash) => {
    const hit = held.get(hash as string)
    if (hit !== undefined) {
      held.delete(hash as string) // recency rides the Map's insertion order
      held.set(hash as string, hit)
      return hit
    }
    let bytes: Uint8Array
    try {
      bytes = tape.read(hash)
    } catch {
      return undefined
    }
    const block = decodeBlock(hash, bytes)
    if (block !== undefined) {
      held.set(hash as string, block)
      if (held.size > DECODED) held.delete(held.keys().next().value as string)
    }
    return block
  }
}

/** The reach in COMMIT ORDER — leaves before roots: every record after
 * the parents it lays, a post-order over the parent edges walked with an
 * explicit stack (a trajectory is as deep as the tape is long). Total
 * against the holes: a parent that reads as no record — a descriptor's
 * blob edge, an evicted record — is simply not in the closure; the
 * surviving subgraph comes back, its skeleton of names intact inside the
 * survivors. The order a closure commits in through the one verb wherever
 * it is re-committed — the endpoint's law met by construction. */
export const closureOf = (read: BlockReader, roots: readonly Hash[]): readonly Block[] => {
  const out: Block[] = []
  const seen = new Set<Hash>()
  const stack: { block: Block; next: number }[] = []
  const enter = (hash: Hash): void => {
    if (seen.has(hash)) return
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

/** The reach (§2.1) as the SET of addresses one root holds — the
 * surviving records of its closure; the endpoint reads a root back by it in
 * tape order (the total order's own subsequence, consistent with
 * causality by §2.4). One walk, two views. */
export const reach = (read: BlockReader, root: Hash): ReadonlySet<Hash> => new Set(closureOf(read, [root]).map((block) => block.id))

/** The closure law at an endpoint, stated once (§8): a bundle is ONE closure
 * — one root, the record no other record in the bundle names as a
 * parent; the rest stand beneath it. The endpoint refuses any other shape,
 * and a peer's root is the signature record that attests the bundle.
 * Answers the roots' positions, so a refusal can name them. */
export const rootsOf = (drafts: readonly Draft[]): readonly number[] => {
  const named = new Set<string>()
  for (const draft of drafts) for (const parent of draft.parents) named.add(parent as string)
  return drafts.flatMap((draft, at) => (named.has(idOf(draft) as string) ? [] : [at]))
}

/** The edges a record lays onto the TAPE: every parent but a
 * descriptor's blob, which points into the blob store — a payload
 * present, or dead (§9: the descriptor stands as its tombstone). A
 * commit requires exactly these to stand. */
export const tapeEdges = (draft: Draft): readonly Hash[] => {
  const body = draft.body
  return body.kind === "bytes" ? draft.parents.filter((parent) => parent !== body.blob) : draft.parents
}
