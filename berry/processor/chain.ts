import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, Call } from "../tape/block.ts"
import { callsOf, recordOfContent } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"

/**
 * THE CHAIN (§5) — everything derived from it, and nothing written: the
 * fold (the chain's facts from the tape — the tip, the terminal, the
 * queue — a left fold over the scan order), the window walk, and the
 * readers over both. A derivation of the MEDIUM alone: the register file
 * is the processor's own (volatile) state and never enters here. Erase
 * the cache and refolding one tape restores the chain bit-for-bit (§12.2).
 */

export type Chain = Readonly<{
  /** The chain's tip; undefined until the first output starts the chain. */
  tip?: Hash
  status: "open" | "closed"
  inputQueue: readonly Hash[]
}>

/** The trace-ending instruction's name, written once: the fold's terminal
 * test (an answered close is the terminal, §6) and the close composer
 * (processor/instructions.ts) both read it here. */
export const CLOSE = "close"

/** One frame of the window: a chain block and, for an output, the
 * inputs that cycle consumed — in the parents' own order. */
export type WindowFrame = Readonly<{ block: Block; drawn: readonly Hash[] }>

/**
 * THE CHAIN WALK, stated once: from `tip` back until `after` (the
 * visibility cursor) or the chain's base, newest frame first. An output
 * continues the chain only through an output/result parent and draws
 * its input parents; a result continues through its first parent; the
 * walk ends where the chain reaches non-chain material. Lazy — a reader
 * that stops at a boundary (the cycle count, a return program) walks only its
 * turn; the compiler renders every frame to the cursor, and the
 * eviction program keeps exactly their bytes (§9) — one walk, so no
 * derivation can drift from the window the compile reads.
 */
export function* walkWindow(read: BlockReader, tip: Hash | undefined, after: Hash | undefined): IterableIterator<WindowFrame> {
  let cursor = tip
  while (cursor !== undefined && cursor !== after) {
    const block = read(cursor)
    if (block === undefined) return
    if (block.body.kind === "output") {
      let next: Hash | undefined
      const drawn: Hash[] = []
      for (const parent of block.parents) {
        const held = read(parent)
        if (held === undefined) continue
        if (next === undefined && (held.body.kind === "output" || held.body.kind === "result")) next = parent
        else if (held.body.kind === "input") drawn.push(parent)
      }
      yield { block, drawn }
      cursor = next
    } else if (block.body.kind === "result") {
      yield { block, drawn: [] }
      cursor = block.parents[0]
    } else {
      return // the chain's base reaches non-chain material: the walk ends
    }
  }
}

/** The call a result answers: slot `at` of the bundle the named output
 * declared — the one reader, for the fold's close check and every program
 * that asks which tool call a result answered. */
export const callOf = (read: BlockReader, output: Hash, at: number): Call | undefined => {
  const block = read(output)
  if (block === undefined || block.body.kind !== "output") return undefined
  return callsOf(block.body.completion)[at]
}

/** THE CONTEXT TAG, read once (§3: Tomasulo's tag, the TLB's ASID): the
 * spawn call a record belongs to — its own `spawn` field on an input or
 * output, and for a result the tag of the call it answers. Undefined is
 * the untagged stream: the base context, or a segment the monitor's seam
 * law attributes. A derivation, never a guess — the writer that
 * interleaves is the writer that tags. */
export const contextTagOf = (read: BlockReader, block: Block): Hash | undefined => {
  if (block.body.kind === "input" || block.body.kind === "output") return block.body.spawn
  if (block.body.kind !== "result") return undefined
  const output = read(block.body.call)
  return output?.body.kind === "output" ? output.body.spawn : undefined
}

/**
 * The fold's checkpoint: how far the derivation has read and what it
 * holds. Over an append-only medium a checkpoint never invalidates — the
 * history behind `position` cannot change (§12.1) — so advancing costs
 * O(new records), and the full refold from zero stays the proving
 * derivation (§12.2): a test pins the two equal at every step.
 */
export type FoldState = {
  /** scan entries already folded — the checkpoint's place in tape order */
  position: number
  tip: Hash | undefined
  status: Chain["status"]
  /** the world's undrawn inputs, in arrival order */
  inputQueue: Hash[]
}

export const freshFold = (): FoldState => ({ position: 0, tip: undefined, status: "open", inputQueue: [] })

/** The checkpoint's chain — the same shape the full fold derives. */
export const chainOf = (state: FoldState): Chain => ({
  ...(state.tip === undefined ? {} : { tip: state.tip }),
  status: state.status,
  inputQueue: [...state.inputQueue],
})

/**
 * The one fold law, advancing a checkpoint over the tape. The first
 * output starts the chain; outputs and results extend it only from its
 * edge — an unchained or forked write is inert. An answered close-trap
 * is the terminal. Inputs not yet drawn into the trace are the queue;
 * stored data (kind "data") is inert until fetched — it never queues.
 * An edge points only at what is written (§3), so an input always
 * precedes its consumer and the queue is the whole consumable set.
 *
 * The fold reads and scans; the writing port is out of its type reach —
 * §10.1 confinement of the one := extends to every derivation.
 */
export const advanceFold = (tape: Pick<Tape, "scan">, read: BlockReader, state: FoldState): void => {
  const order = tape.scan()
  for (let at = state.position; at < order.length; at += 1) {
    state.position = at + 1
    const block = read(order[at] as Hash)
    if (block === undefined) continue
    const body = block.body
    if (body.kind === "input") {
      state.inputQueue.push(block.id)
      continue
    }
    if (body.kind === "output" || body.kind === "result") {
      // the trajectory is the chain (§5): the first output is the base
      // case; after that a block extends the trace only from its tip
      if (state.tip === undefined) {
        if (body.kind !== "output") continue // a result cannot start a chain
      } else if (block.parents[0] !== state.tip) {
        continue
      }
      state.tip = block.id
      // only an output draws inputs into the turn; a result's parents are
      // its call and its data edges — they deliver nothing and consume nothing
      if (body.kind === "output" && state.inputQueue.length > 0) {
        const drawn = new Set(block.parents as readonly string[])
        state.inputQueue = state.inputQueue.filter((id) => !drawn.has(id as string))
      }
      if (body.kind === "result" && callOf(read, body.call, body.at ?? 0)?.tool === CLOSE) {
        // a fault states; it closes nothing — only a clean pair is the terminal
        const record = recordOfContent(body.content)
        if (record === undefined || !("fault" in record)) state.status = "closed"
      }
    }
    // data and unknown kinds: inert (§3 forward compatibility)
  }
}

/** A context's slice of the queue, one statement: the pending inputs
 * whose tag is the context's own — the untagged stream for an untagged
 * context. The step draws its slice (a settled turn consumes what was
 * addressed to it, never a parallel thread's mail); the dispatcher hands
 * each thread its own. On a tape with no tags the untagged slice IS the
 * whole queue — the historical law unchanged. */
export const queueSliceOf = (read: BlockReader, queue: readonly Hash[], spawn: Hash | undefined): readonly Hash[] =>
  queue.filter((id) => {
    const held = read(id)
    return held?.body.kind === "input" && held.body.spawn === spawn
  })

/** THE PREDECESSOR (§2.1): the predecessor a message arrives after — the last queued
 * input, else the chain's tip; nothing on an empty tape. A record is an
 * event: the port leads the local world's input with this, and a peer
 * writes the same law from the tip it last saw (its causal past), so
 * the same words at two moments are two events and a repeat at one
 * moment is one record. */
export const predecessorOf = (chain: Pick<Chain, "tip" | "inputQueue">): Hash | undefined =>
  chain.inputQueue[chain.inputQueue.length - 1] ?? chain.tip

/** The full derivation — a fresh checkpoint advanced over the whole tape:
 * one statement of the law, whichever road reads it. */
export const foldChain = (tape: Pick<Tape, "scan">, read: BlockReader): Chain => {
  const state = freshFold()
  advanceFold(tape, read, state)
  return chainOf(state)
}

/** The slice's cycles (§13 budgets): model cycles since the turn's last
 * boundary — a halt output, or the supervisor's own preemption (a machine-
 * provenance watchdog) — walking the chain back from the tip. Derived,
 * never counted: the supervisor's clock is the tape. */
export const cyclesOf = (read: BlockReader, chain: Chain): number => {
  let cycles = 0
  for (const { block } of walkWindow(read, chain.tip, undefined)) {
    if (block.body.kind !== "output") continue
    // a halt, or the machine's own output — a preemption, a return: the turn
    // ended there, and the machine's acts are never the model's cycles
    if (block.body.completion.stop === "halt" || block.provenance !== "model") break
    cycles += 1
  }
  return cycles
}

/**
 * The pairing law's reader (§3), total over BUNDLES: the trace ends on
 * an unanswered trap when the tip is a trap output with fewer committed
 * results than calls — the dangling output comes back with how many
 * slots are already answered and how many are still outstanding, ready to pair
 * the rest. A fully paired bundle answers undefined, exactly as a paired
 * lone call always has.
 */
export const unansweredTrap = (read: BlockReader, chain: Chain): Readonly<{ output: Block; answered: number; outstanding: number }> | undefined => {
  if (chain.tip === undefined) return undefined
  // walk the leading pairs back to their output: results at the tip
  // all name the same bundle (pairs follow their output on the chain)
  let answered = 0
  let cursor: Hash | undefined = chain.tip
  let named: Hash | undefined
  while (cursor !== undefined) {
    const block = read(cursor)
    if (block === undefined) return undefined
    if (block.body.kind === "result") {
      if (named !== undefined && block.body.call !== named) return undefined // a different call's result: not this bundle
      named = block.body.call
      answered += 1
      cursor = block.parents[0]
      continue
    }
    if (block.body.kind !== "output" || block.body.completion.stop !== "trap") return undefined
    if (named !== undefined && named !== block.id) return undefined // the pairs answered someone else
    // a malformed trap (no call at all) still has its ONE diagnostic result outstanding
    const outstanding = Math.max(1, callsOf(block.body.completion).length) - answered
    return outstanding > 0 ? { output: block, answered, outstanding } : undefined
  }
  return undefined
}
