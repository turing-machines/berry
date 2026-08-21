import type { Hash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Block, Call } from "../tape/block.ts"
import { callsOf, decodeBlock, recordOfContent } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"

/**
 * The fold (§5): the chain's facts derive from the tape — the edge, the
 * terminal, the queue. Nothing else lives here: registers are the
 * processor's own (volatile) state, never a derivation of the medium.
 * Erase the cache and refolding one tape restores the chain bit-for-bit
 * (§12.2).
 */

export type Chain = Readonly<{
  /** The chain's tip; undefined until the first output starts the chain. */
  tip?: Hash
  status: "open" | "closed"
  inputQueue: readonly Hash[]
}>

/** What a cycle sees: the chain's facts plus the register file. */
export type State = Readonly<{
  chain: Chain
  registers: Registers
}>

/** The decode memo's bound: enough for any working window; misses re-decode. */
const DECODED = 4096

/** The reader memoizes decoded blocks freely: the bytes behind an address
 * are immutable (§2.1), so a cached decode can never be wrong — only
 * absent. Absence is never cached: an address unknown now may commit later. */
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

/** One frame of the window: a chain block and, for an output, the
 * inputs that cycle consumed — in the parents' own order. */
export type WindowFrame = Readonly<{ block: Block; drawn: readonly Hash[] }>

/**
 * THE CHAIN WALK, stated once: from `tip` back until `after` (the
 * visibility cursor) or the chain's base, newest frame first. An output
 * continues the chain only through an output/result parent and draws
 * its input parents; a result continues through its first parent; the
 * walk ends where the chain reaches non-chain material. Lazy — a reader
 * that stops at a boundary (the burn, a return program) walks only its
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

/** The call a result answers: its slot of the named output's bundle —
 * the one reader, for the fold's close check and every program that
 * asks which tool call a pair answered. */
export const callOf = (read: BlockReader, resultCall: Hash, at: number): Call | undefined => {
  const output = read(resultCall)
  if (output === undefined || output.body.kind !== "output") return undefined
  return callsOf(output.body.completion)[at]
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
  status: "open" | "closed"
  /** the world's undrawn words, in arrival order */
  pending: Hash[]
}

export const freshFold = (): FoldState => ({ position: 0, tip: undefined, status: "open", pending: [] })

/** The checkpoint's chain — the same shape the full fold derives. */
export const chainOf = (state: FoldState): Chain => ({
  ...(state.tip === undefined ? {} : { tip: state.tip }),
  status: state.status,
  inputQueue: [...state.pending],
})

/**
 * The one fold law, advancing a checkpoint over the tape. The first
 * output starts the chain; outputs and results extend it only from its
 * edge — an unchained or forked write is inert. An answered close-trap
 * is the terminal. Inputs not yet drawn into the trace are the queue;
 * stored data (kind "data") is inert until fetched — it never queues.
 * An edge points only at what is written (§3), so an input always
 * precedes its consumer and the pending list is the whole consumable set.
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
      state.pending.push(block.id)
      continue
    }
    if (body.kind === "output" || body.kind === "result") {
      // the trajectory is the chain (§5): the first output is the base
      // case; after that a block extends the trace only from its edge
      if (state.tip === undefined) {
        if (body.kind !== "output") continue // a result cannot start a chain
      } else if (block.parents[0] !== state.tip) {
        continue
      }
      state.tip = block.id
      // only an output draws inputs into the turn; a result's parents are
      // its call and data pins — they deliver nothing and consume nothing
      if (body.kind === "output" && state.pending.length > 0) {
        const drawn = new Set(block.parents as readonly string[])
        state.pending = state.pending.filter((id) => !drawn.has(id as string))
      }
      if (body.kind === "result" && callOf(read, body.call, body.at ?? 0)?.tool === "close") {
        // a fault states; it closes nothing — only a clean pair is the terminal
        const record = recordOfContent(body.content)
        if (record === undefined || !("fault" in record)) state.status = "closed"
      }
    }
    // data and unknown kinds: inert (§3 forward compatibility)
  }
}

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

/** The slice's burn (§13 budgets): model cycles since the turn's last
 * boundary — a halt output, or the supervisor's own cut (a machine-
 * provenance watchdog) — walking the chain back from the tip. Derived,
 * never counted: the supervisor's clock is the tape. */
export const cyclesOf = (read: BlockReader, chain: Chain): number => {
  let cycles = 0
  for (const { block } of walkWindow(read, chain.tip, undefined)) {
    if (block.body.kind !== "output") continue
    // a halt, or the machine's own output — a cut, a return: the turn
    // ended there, and the machine's acts are never the model's cycles
    if (block.body.completion.stop === "halt" || block.provenance !== "model") break
    cycles += 1
  }
  return cycles
}

/**
 * The pairing law's reader (§3), total over BUNDLES: the trace ends on
 * an unanswered trap when the tip is a trap output with fewer standing
 * results than calls — the dangling output comes back with how many
 * slots are already answered and how many are still outstanding, ready to pair
 * the rest. A fully paired bundle answers undefined, exactly as a paired
 * lone call always has.
 */
export const unansweredTrap = (read: BlockReader, chain: Chain): Readonly<{ output: Block; answered: number; owed: number }> | undefined => {
  if (chain.tip === undefined) return undefined
  // walk the leading pairs back to their output: results at the edge
  // all name the same bundle (pairs follow their output on the chain)
  let answered = 0
  let cursor: Hash | undefined = chain.tip
  let named: Hash | undefined
  while (cursor !== undefined) {
    const block = read(cursor)
    if (block === undefined) return undefined
    if (block.body.kind === "result") {
      if (named !== undefined && block.body.call !== named) return undefined // a different call's pair: not this bundle
      named = block.body.call
      answered += 1
      cursor = block.parents[0]
      continue
    }
    if (block.body.kind !== "output" || block.body.completion.stop !== "trap") return undefined
    if (named !== undefined && named !== block.id) return undefined // the pairs answered someone else
    // a malformed trap (no call at all) still owes its ONE diagnostic pair
    const owed = Math.max(1, callsOf(block.body.completion).length) - answered
    return owed > 0 ? { output: block, answered, owed } : undefined
  }
  return undefined
}
