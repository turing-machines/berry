import type { Hash, Json } from "../tape/hash.ts"
import { canonicalText } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { BlockReader, Chain } from "../processor/fold.ts"
import { foldChain, readerOf } from "../processor/fold.ts"
import { compile } from "../processor/compile.ts"
import type { Registers } from "../processor/registers.ts"

/**
 * The eviction program (§9, §13): the medium's compaction behind the
 * visibility floor — Atlas's one-level store, run on the monitor's
 * policy and never as a machine operation. Erasure is lawful exactly
 * when no future compile changes by a byte, and this program cannot
 * perform unlawful erasure: it copies the working set onto a FRESH
 * medium as a subsequence of the tape's order, then proves §12.9 — the
 * fold's facts deep-equal, the compile byte-identical — before
 * returning. On any mismatch it refuses; the source is never written.
 */

/** The floor: what the machine can still see. `after` ends the window —
 * its name survives as the cursor, its bytes need not; the pins (the
 * system declaration, the disk root, standing bindings, a process image
 * meant to outlive the cold) survive with their standing closure. */
export type Floor = Readonly<{
  system?: Hash
  after?: Hash
  pins?: readonly Hash[]
}>

/**
 * The working set (§9): the reach of the visibility floor. The window
 * walk mirrors the compiler's — drift between the two cannot hide,
 * because the eviction proof compares the compile itself. The pin walk
 * descends through standing data alone: a pinned chain block keeps its
 * bytes but never resurrects the trace behind the floor.
 */
export const workingSet = (read: BlockReader, chain: Chain, floor: Floor): ReadonlySet<Hash> => {
  const keep = new Set<Hash>()
  // the window: tip back to the floor, with the inputs its outputs drew
  let cursor = chain.tip
  while (cursor !== undefined && cursor !== floor.after) {
    const block = read(cursor)
    if (block === undefined) break
    keep.add(cursor)
    if (block.body.kind === "output") {
      let next: Hash | undefined
      for (const parent of block.parents) {
        const held = read(parent)
        if (held === undefined) continue
        if (next === undefined && (held.body.kind === "output" || held.body.kind === "result")) next = parent
        else if (held.body.kind === "input") keep.add(parent)
      }
      cursor = next
    } else if (block.body.kind === "result") {
      cursor = block.parents[0]
    } else {
      break // the chain's base reaches non-chain material: the walk ends
    }
  }
  // the queue: the world's undrawn words, their bytes alone — an input's
  // lead edge points at the moment it arrived, and walking it would
  // resurrect the trace
  for (const id of chain.inputQueue) keep.add(id)
  // the pins: the standing reach
  const stack: Hash[] = [...(floor.system === undefined ? [] : [floor.system]), ...(floor.pins ?? [])]
  while (stack.length > 0) {
    const at = stack.pop() as Hash
    if (keep.has(at)) continue
    const block = read(at)
    if (block === undefined) continue
    keep.add(at)
    if (block.body.kind === "data") for (const parent of block.parents) stack.push(parent)
  }
  return keep
}

/** The proof's register file: the floor as the machine would hold it —
 * the same file on both sides, so any byte drift is the medium's. */
const registersOf = (floor: Floor): Registers => ({
  ...(floor.system === undefined ? {} : { system: floor.system }),
  ...(floor.after === undefined ? {} : { after: floor.after }),
  bindings: new Map((floor.pins ?? []).map((pin, held) => [`pin${held}`, pin])),
})

/**
 * Copy the working set from source to target in tape order, then prove
 * the law. The target must be a fresh medium; on refusal it holds an
 * unproven copy and must be discarded — the source is never written, so
 * refusal costs nothing.
 */
export const evict = (
  source: Pick<Tape, "scan" | "read">,
  target: Tape,
  floor: Floor,
): Readonly<{ kept: number; evicted: number }> => {
  const read = readerOf(source)
  const chain = foldChain(source, read)
  const keep = workingSet(read, chain, floor)
  let kept = 0
  let evicted = 0
  for (const hash of source.scan()) {
    if (keep.has(hash)) {
      target.append(source.read(hash))
      kept += 1
    } else {
      evicted += 1
    }
  }
  // §12.9, executed before the medium believes it
  const targetRead = readerOf(target)
  const folded = foldChain(target, targetRead)
  if (canonicalText(folded as unknown as Json) !== canonicalText(chain as unknown as Json)) {
    throw new Error(
      "evict: the fold's facts changed behind the floor — erasure is lawful only when the chain refolds whole; a pin may ride the trace behind the floor, or a pinned input re-queues. Nothing swapped; discard the target",
    )
  }
  const registers = registersOf(floor)
  const before = canonicalText(compile(read, { chain, registers }) as unknown as Json)
  const after = canonicalText(compile(targetRead, { chain: folded, registers }) as unknown as Json)
  if (before !== after) {
    throw new Error(
      "evict: a future compile changed by a byte — the floor does not cover the working set; widen the pins or move `after`. Nothing swapped; discard the target",
    )
  }
  return { kept, evicted }
}
