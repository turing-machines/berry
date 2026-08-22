import type { Hash } from "../tape/hash.ts"
import type { Block, Call } from "../tape/block.ts"
import { callsOf, recordOfContent } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Tape } from "../tape/tape.ts"

/**
 * THE SPINE — one physical chain and its readers (§2). The DAG admits
 * many paths; execution and audit need one total order of commits. The
 * fold law is a left fold over the scan, the canonical reduction:
 *
 *   - the first output opens the chain; an output or result continues it
 *     only from the tip (`parents[0] === tip`); any other output or result
 *     is INERT — a fork of the physical chain does not exist by law, not
 *     by prohibition;
 *   - an input never moves the tip — it joins the queue; an output
 *     withdraws from the queue the inputs standing in its parents
 *     (consumption is read off the graph, never off a state);
 *   - a cleanly answered close pair is the chain's terminal.
 *
 * `tip` is the fold's fact, never a register. The classical PC decomposes
 * here by the medium's own theorem: the auto-increment stays on the spine
 * (the tip moves only by append), the JUMP moves into the visibility
 * coordinates (`base` and the selection). A writable tip would be a
 * reorg — unrepresentable (A1, A2) — which is why finality, the arbiter's
 * one CAS point and the audit's total order come for free.
 *
 * Logical multiplicity of streams is not a second spine but ATTRIBUTION:
 * a record may wear a TAG (Tomasulo's tag, the TLB's ASID); a result's tag
 * reads off its call. The untagged stream is the base stream. To the
 * mechanism the tag is OPAQUE — a stamp and an equality, nothing more; the
 * body's field is spelled `spawn` (the upper floor's word for what the
 * label holds), and the mechanism reads the field without taking the word,
 * as hardware compares an ASID knowing nothing of "process".
 *
 * Every derivation here is a pure function: zero writes.
 */

export type Chain = Readonly<{ tip?: Hash; status: "open" | "closed"; inputQueue: readonly Hash[] }>

/** The fold's checkpoint — the FSM's own registers: O(1) per record,
 * erasable, restored by a full refold bit for bit (the TLB class of
 * cache). `consumed` keeps the graph's consumption exact against any
 * tape, lawful or hostile: an input an output already drew never joins
 * the queue, whenever it is scanned. */
export type FoldState = { position: number; tip?: Hash; status: Chain["status"]; inputQueue: Hash[]; consumed: Set<Hash> }

export const foldStart = (): FoldState => ({ position: 0, status: "open", inputQueue: [], consumed: new Set() })

/** The one reader of the close law: a result answering slot `at` of a
 * bundle whose call is `close`, carrying no fault — a fault states, it
 * closes nothing. */
const closesCleanly = (read: BlockReader, result: Block): boolean => {
  if (result.body.kind !== "result") return false
  const call = callOf(read, result.body.call, result.body.at ?? 0)
  if (call?.tool !== "close") return false
  return recordOfContent(result.body.content)?.["fault"] === undefined
}

/** The checkpoint fold: continue from where the state stood to the scan's
 * end. The full fold is this same function over a fresh state — the two
 * are bit-equal by construction (pinned by test). */
export const advanceFold = (scan: Tape["scan"], read: BlockReader, state: FoldState): void => {
  const order = scan()
  for (; state.position < order.length; state.position += 1) {
    const hash = order[state.position] as Hash
    const block = read(hash)
    if (block === undefined) continue // junk is inert
    const body = block.body
    if (body.kind === "input") {
      if (!state.consumed.has(hash)) state.inputQueue.push(hash)
      continue
    }
    if (body.kind !== "output" && body.kind !== "result") continue
    // the spine law: the first output opens; after that, only from the tip
    if (state.tip === undefined ? body.kind !== "output" : block.parents[0] !== state.tip) continue
    state.tip = hash
    if (body.kind === "output") {
      for (const parent of block.parents) state.consumed.add(parent)
      state.inputQueue = state.inputQueue.filter((held) => !state.consumed.has(held))
    } else if (closesCleanly(read, block)) {
      state.status = "closed"
    }
  }
}

/** The chain as the checkpoint reads it now — a snapshot, immutable. */
export const chainOf = (state: FoldState): Chain => ({
  ...(state.tip === undefined ? {} : { tip: state.tip }),
  status: state.status,
  inputQueue: [...state.inputQueue],
})

/** The full fold — from the tape alone. */
export const foldChain = (scan: Tape["scan"], read: BlockReader): Chain => {
  const state = foldStart()
  advanceFold(scan, read, state)
  return chainOf(state)
}

/** One step of the window walk: a chain record and the inputs its turn
 * drew (an output's input parents, in parent order; a result draws none). */
export type WindowStep = Readonly<{ block: Block; drawn: readonly Hash[] }>

/** THE ONE WALK — from the tip back to `base` (the live region's boundary),
 * tip first: the compiler, the cycle counter and every upper reader walk
 * through here. The walk stops BEFORE reading the record `base` names,
 * at a hole, or at anything that is not a chain record. An output
 * continues through its first output/result parent (the chain's first
 * output stands on no tip — its parents[0] may be an input it drew); a
 * result continues through parents[0]. */
export function* walkWindow(read: BlockReader, tip?: Hash, base?: Hash): Generator<WindowStep, void, undefined> {
  let cursor = tip
  while (cursor !== undefined && cursor !== base) {
    const block = read(cursor)
    if (block === undefined) return
    const body = block.body
    if (body.kind === "output") {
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
      continue
    }
    if (body.kind === "result") {
      yield { block, drawn: [] }
      cursor = block.parents[0]
      continue
    }
    return
  }
}

/** The tag reader, one: an input or output wears its own; a result wears
 * its call's; stored data and descriptors wear none. Opaque — a stamp. */
export const tagOf = (read: BlockReader, block: Block): Hash | undefined => {
  const body = block.body
  if (body.kind === "input" || body.kind === "output") return body.spawn
  if (body.kind === "result") {
    const call = read(body.call)
    return call?.body.kind === "output" ? call.body.spawn : undefined
  }
  return undefined
}

/** The queue slice of one tag — the inputs a settled turn of that stream
 * draws: an equality over the stamp, the untagged slice for `undefined`.
 * A stale queue entry that no longer reads is the untagged stream's. */
export const queueSliceOf = (read: BlockReader, queue: readonly Hash[], tag?: Hash): readonly Hash[] =>
  queue.filter((hash) => {
    const block = read(hash)
    return (block === undefined ? undefined : tagOf(read, block)) === tag
  })

/** Which call a result answers: slot `at` of the bundle the output
 * declares — `calls` before the lone `call`, issue order the law. A slot
 * outside the bundle names nothing. */
export const callOf = (read: BlockReader, output: Hash, at: number): Call | undefined => {
  const block = read(output)
  if (block?.body.kind !== "output") return undefined
  const index = Math.trunc(at)
  return index < 0 ? undefined : callsOf(block.body.completion)[index]
}

/** A trap the chain holds open: its output, how many slots stand
 * answered, and the calls still owed — in issue order. */
export type Trap = Readonly<{ output: Block; answered: number; outstanding: readonly Call[] }>

/** The reader of the pair law: does the chain's tip owe a result? A trap
 * output on top owes its whole bundle; a result on top owes whatever
 * slots of its bundle follow it (slots answer in order, `at` the slot);
 * anything else owes nothing. */
export const unansweredTrap = (read: BlockReader, chain: Chain): Trap | undefined => {
  if (chain.tip === undefined) return undefined
  const top = read(chain.tip)
  if (top === undefined) return undefined
  if (top.body.kind === "output") {
    if (top.body.completion.stop !== "trap") return undefined
    const calls = callsOf(top.body.completion)
    return calls.length === 0 ? undefined : { output: top, answered: 0, outstanding: calls }
  }
  if (top.body.kind !== "result") return undefined
  const output = read(top.body.call)
  if (output?.body.kind !== "output") return undefined
  const calls = callsOf(output.body.completion)
  const answered = Math.trunc(top.body.at ?? 0) + 1
  return answered >= calls.length ? undefined : { output, answered, outstanding: calls.slice(answered) }
}

/** The cycles of the current slice — a DERIVATION, never a counter: model
 * outputs since the turn's last boundary (a halt, or a previous
 * preemption), read off the chain through the one walk — the whole
 * chain, not the window: a moved `base` buys no fresh slice. */
export const cyclesOf = (read: BlockReader, chain: Chain): number => {
  let cycles = 0
  for (const { block } of walkWindow(read, chain.tip)) {
    if (block.body.kind !== "output") continue
    const stop = block.body.completion.stop
    if (stop === "halt" || stop === "watchdog") break
    cycles += 1
  }
  return cycles
}

/** The event's predecessor: what a message arrives after — the last
 * queued input, else the tip. The same words at two moments are two
 * events, never one collapsed record. */
export const predecessorOf = (chain: Pick<Chain, "tip" | "inputQueue">): Hash | undefined =>
  chain.inputQueue.length > 0 ? chain.inputQueue[chain.inputQueue.length - 1] : chain.tip
