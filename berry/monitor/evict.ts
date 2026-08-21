import type { Hash, Json } from "../tape/hash.ts"
import { canonicalText } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { BlockReader } from "../tape/closure.ts"
import { readerOf } from "../tape/closure.ts"
import { blockAddressesOf, contentOfBody, recordOfContent } from "../tape/block.ts"
import type { Chain } from "../processor/chain.ts"
import { foldChain, walkWindow } from "../processor/chain.ts"
import { compile } from "../processor/compile.ts"
import type { Registers } from "../processor/registers.ts"
import { activeContextSpawn, contextRecords } from "./monitor.ts"

/**
 * The eviction program (§9, §13): the medium's compaction behind the
 * visibility watermark — Atlas's one-level store, run on the monitor's
 * policy and never as a machine operation. Erasure is lawful exactly
 * when no future compile changes by a byte, and this program cannot
 * perform unlawful erasure: it copies the working set onto a FRESH
 * medium as a subsequence of the tape's order, then proves §12.9 — the
 * fold's facts deep-equal, the compile byte-identical — before
 * returning. On any mismatch it refuses; the source is never written.
 */

/** The watermark: what the machine can still see. `after` ends the window —
 * its name survives as the cursor, its bytes need not; the control registers (the
 * system declaration, the disk root, current bindings, a process image
 * meant to outlive the cold) survive with their stored closure. */
export type Watermark = Readonly<{
  system?: Hash
  after?: Hash
  pins?: readonly Hash[]
}>

/**
 * The working set (§9): the reach of the visibility watermark. The window
 * IS the compiler's walk (walkWindow — one statement, so the working set
 * cannot drift from what the compile reads; the eviction proof compares
 * the compile itself besides). The pin walk descends through stored
 * data alone: a pinned chain block keeps its bytes but never resurrects
 * the trace behind the watermark.
 */
export const workingSet = (read: BlockReader, chain: Chain, watermark: Watermark): ReadonlySet<Hash> => {
  const keep = new Set<Hash>()
  // A visible typed reference retains its target and the target's typed-edge
  // closure, but never follows trace leads across the watermark.
  const visited = new Set<Hash>()
  const retainReferenceClosure = (block: ReturnType<BlockReader>): void => {
    if (block === undefined) return
    const stack = [...blockAddressesOf(contentOfBody(block.body))]
    while (stack.length > 0) {
      const address = stack.pop() as Hash
      if (visited.has(address)) continue
      visited.add(address)
      const held = read(address)
      if (held === undefined) continue
      keep.add(address)
      stack.push(...blockAddressesOf(contentOfBody(held.body)))
    }
  }
  // A called context's spawn boundary is its restorable identity. If its
  // own compaction moved `after` past that boundary, retain the called
  // segment until it returns; afterwards the base context's watermark may
  // erase it whole. This is storage retention, never context visibility.
  const spawn = activeContextSpawn(read, chain)
  let saved: Hash | undefined
  // the window: tip back to the watermark (or active spawn), with the inputs its outputs drew
  for (const { block, drawn } of walkWindow(read, chain.tip, spawn ?? watermark.after)) {
    keep.add(block.id)
    retainReferenceClosure(block)
    if (spawn !== undefined && block.body.kind === "result" && block.body.call === spawn) {
      const held = recordOfContent(block.body.content)?.["saved"]
      if (typeof held === "string") saved = held as Hash
    }
    for (const input of drawn) {
      keep.add(input)
      retainReferenceClosure(read(input))
    }
  }
  // `walkWindow` stops before its boundary; the return program and the
  // context projection both need the spawn call, and return needs the
  // caller image named by its result.
  for (const address of [spawn, saved]) {
    if (address === undefined) continue
    const block = read(address)
    if (block === undefined) continue
    keep.add(address)
    retainReferenceClosure(block)
  }
  // the queue: the world's undrawn words, their bytes alone — an input's
  // lead edge points at the predecessor it arrived after, and walking it would
  // resurrect the trace
  for (const id of chain.inputQueue) {
    keep.add(id)
    retainReferenceClosure(read(id))
  }
  // the control registers: the pinned reach
  const stack: Hash[] = [...(watermark.system === undefined ? [] : [watermark.system]), ...(watermark.pins ?? [])]
  const pinWalked = new Set<Hash>()
  while (stack.length > 0) {
    const at = stack.pop() as Hash
    if (pinWalked.has(at)) continue
    pinWalked.add(at)
    const block = read(at)
    if (block === undefined) continue
    keep.add(at)
    retainReferenceClosure(block)
    if (block.body.kind === "data") for (const parent of block.parents) stack.push(parent)
  }
  return keep
}

/** The proof's register file: the watermark as the machine would hold it —
 * the same file on both sides, so any byte drift is the medium's. */
const registersOf = (watermark: Watermark): Registers => ({
  ...(watermark.system === undefined ? {} : { system: watermark.system }),
  ...(watermark.after === undefined ? {} : { after: watermark.after }),
  bindings: new Map((watermark.pins ?? []).map((pin, held) => [`pin${held}`, pin])),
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
  watermark: Watermark,
): Readonly<{ kept: number; evicted: number }> => {
  const read = readerOf(source)
  const chain = foldChain(source, read)
  const keep = workingSet(read, chain, watermark)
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
      "evict: the fold's facts changed behind the watermark — erasure is lawful only when the chain refolds whole; a pin may ride the trace behind the watermark, or a pinned input re-queues. Nothing swapped; discard the target",
    )
  }
  const registers = registersOf(watermark)
  const before = canonicalText(compile(read, chain, registers) as unknown as Json)
  const after = canonicalText(compile(targetRead, folded, registers) as unknown as Json)
  if (before !== after) {
    throw new Error(
      "evict: a future compile changed by a byte — the watermark does not cover the working set; widen the control registers or move `after`. Nothing swapped; discard the target",
    )
  }
  const beforeContext = canonicalText(compile(read, chain, registers, contextRecords(read, chain, undefined, watermark.after)) as unknown as Json)
  const afterContext = canonicalText(compile(targetRead, folded, registers, contextRecords(targetRead, folded, undefined, watermark.after)) as unknown as Json)
  if (beforeContext !== afterContext) {
    throw new Error(
      "evict: the context projection changed behind the watermark — an active spawn boundary or return frame fell outside the working set. Nothing swapped; discard the target",
    )
  }
  return { kept, evicted }
}
