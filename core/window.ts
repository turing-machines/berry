import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { Block } from "./block.ts"
import { GRAPH_PARENT_UNKNOWN, MACHINE_KIND, MESSAGE_TYPE } from "./block.ts"
import { isJsonObject } from "./json.ts"
import { decodeMessage } from "./message.ts"
import type { BlockReader, MapView } from "./store.ts"
import { CHECKPOINT_OP, WINDOW_AFTER_KEY } from "./store.ts"

/**
 * The exclusive Window boundary (§9.4): the addressed block with every
 * predecessor leaves the Window, and so does the call/result pair that
 * established it — setting a boundary never becomes the only visible
 * content above it. `establishedBy` is the sys_store result carrying the
 * current `window/after` entry.
 */
export type WindowBoundary = Readonly<{
  block: BlockId
  establishedBy?: BlockId
}>

/**
 * §9.4: the ONE derivation of the exclusive boundary from a standing
 * `window/after` entry — Step's composition and every reader's fold of
 * "what this head sees" consume it, so no reader can disagree with the
 * machine. A spawned head's first-parent history runs through the
 * caller's whole past by construction (§13.3); the boundary is what
 * makes that past the caller's alone — a door that ignored it served
 * main's trajectory as the child's. Resolution is the caller's: Step
 * resolves through its view (overlay included), a door through the
 * snapshot.
 */
export const windowBoundaryOf = (store: MapView): WindowBoundary | undefined => {
  const standing = store.get(WINDOW_AFTER_KEY)
  if (standing === undefined) return undefined
  // §8.1: an entry IS its block — a content-less boundary is
  // unrepresentable, so the boundary derives without a second check.
  return { block: standing.block, establishedBy: standing.result }
}

/** The composition-fixed size budget (§9.5): the measure, its NAME,
 * the fallback ceiling and the token conversion are composition's;
 * Machine only bounds. `unit` names what `sizeOf` counts and is
 * required — a bare number invites the natural unit, and a live model
 * taught its user "tokens" for chars off an unnamed gauge. `perToken`
 * states how many of `sizeOf`'s units one model token is worth —
 * deliberately conservative, so the derived ceiling also reserves
 * generation room. */
export type WindowBudget = Readonly<{
  max: number
  sizeOf: (block: Block) => number
  unit: string
  perToken?: number
}>

/** §9.5: the wall follows the resolved model — the effective ceiling
 * is the lesser of the composition fallback and the adapter-declared
 * context length converted by composition's own measure. No
 * declaration, or no conversion, leaves the fallback standing. */
export const effectiveBudget = (budget: WindowBudget, contextTokens: number | undefined): WindowBudget =>
  contextTokens === undefined || budget.perToken === undefined || !Number.isFinite(contextTokens) || contextTokens <= 0
    ? budget
    : { ...budget, max: Math.min(budget.max, Math.floor(contextTokens * budget.perToken)) }

/** §10.14: the window gauge's reading — how much of the §9.5 budget
 * the composed window holds, in the budget's own NAMED measure. The
 * size boundary cuts silently, so proactive compaction is blind
 * without the fill stated where the model looks. */
export type WindowFill = Readonly<{ size: number; max: number; unit: string }>

/** The fold's answer: the visible slice AND its size under the budget's
 * own measure, derived over the FINAL slice in one place — a separate
 * re-measure once disagreed with the cut after a §9.6 move-back, two
 * counters of one quantity. Without a budget the size reads 0.
 * §10.14: `evicted` counts the blocks the SIZE cut removed — the
 * boundary's own exclusion is the model's chosen gesture, never an
 * eviction — so composition can state the loss: a silent cut reads as
 * a comfortable window exactly while history disappears. */
export type FoldedWindow = Readonly<{ blocks: readonly Block[]; size: number; evicted: number }>

/**
 * The Window (§9.5): the first-parent history from the captured tip back
 * to the nearer of the `window/after` boundary and the size budget,
 * oldest first. An off-path or malformed boundary is a projection fault,
 * never a guessed one (§9.4). The size boundary lands only where §9.6
 * permits: a cut that would show a result without its call moves back to
 * the call; an explicit boundary that splits the pair faults; an
 * irreducible suffix that cannot fit — one exchange or a whole
 * settlement batch — faults composition and demands compaction rather
 * than emitting an invalid context.
 */
export const foldWindow = (
  reader: BlockReader,
  tip: BlockId,
  boundary: WindowBoundary | undefined,
  budget: WindowBudget | undefined,
): FoldedWindow => {
  const newestFirst: Block[] = []
  let sawBoundary = false
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    if (boundary !== undefined && cursor === boundary.block) {
      sawBoundary = true
      break
    }
    const block = reader(cursor)
    if (block === undefined) throw fault(GRAPH_PARENT_UNKNOWN, { parent: cursor })
    newestFirst.push(block)
    cursor = block.parents[0]
  }
  if (boundary !== undefined && !sawBoundary) {
    throw fault("window_boundary_off_path", { boundary: boundary.block, tip })
  }

  let oldestFirst = newestFirst.reverse()
  // §8.4/§9.4: a checkpoint pair is the fold's cache, not conversation —
  // it never projects, the same invisibility the establishing pair has.
  oldestFirst = oldestFirst.filter((block) => !isCheckpointPair(block))
  if (boundary?.establishedBy !== undefined) {
    const pair = establishingPair(reader, boundary.establishedBy)
    oldestFirst = oldestFirst.filter((block) => !pair.has(block.id))
  }

  // §9.6: an explicit boundary that splits a call/result pair faults.
  const visible = new Set<string>(oldestFirst.map((b) => b.id))
  for (const block of oldestFirst) {
    const call = resultCallOf(block)
    if (call !== undefined && !visible.has(call)) {
      throw fault("window_boundary_splits_exchange", { result: block.id, call })
    }
  }

  if (budget === undefined) return { blocks: oldestFirst, size: 0, evicted: 0 }

  // §9.6: the irreducible suffix — the trailing blocks every lawful
  // window is forced to hold, because the tip is always visible and a
  // visible result forces its call with everything between them — must
  // fit the budget. Past it no cut exists: one oversized exchange or a
  // whole over-budget settlement batch faults composition and demands
  // compaction, naming what could not fit, instead of emitting an
  // invalid context.
  const irreducible: Block[] = []
  const stillNeeded = new Set<string>()
  for (let i = oldestFirst.length - 1; i >= 0; i -= 1) {
    if (irreducible.length > 0 && stillNeeded.size === 0) break
    const block = oldestFirst[i] as Block
    irreducible.push(block)
    stillNeeded.delete(block.id)
    const call = resultCallOf(block)
    if (call !== undefined) stillNeeded.add(call)
  }
  const forced = irreducible.reduce((sum, block) => sum + budget.sizeOf(block), 0)
  if (forced > budget.max) {
    throw fault("window_exchange_oversized", { size: forced, max: budget.max, blocks: irreducible.map((b) => b.id).reverse() })
  }

  // §9.5: the size boundary trims oldest-first at message granularity.
  let start = oldestFirst.length
  let used = 0
  while (start > 0) {
    const next = oldestFirst[start - 1] as Block
    const cost = budget.sizeOf(next)
    if (used + cost > budget.max) break // never on the first pass — the newest block rode the irreducible suffix the §9.6 fault already fit under max
    used += cost
    start -= 1
  }

  // §9.6: a cut that would show a result without its call moves back to
  // the call.
  let moved = true
  while (moved) {
    moved = false
    const shown = new Set<string>(oldestFirst.slice(start).map((b) => b.id))
    for (let i = start; i < oldestFirst.length; i += 1) {
      const call = resultCallOf(oldestFirst[i] as Block)
      if (call === undefined || shown.has(call)) continue
      const callIndex = oldestFirst.findIndex((b) => b.id === call)
      if (callIndex < 0) continue // beyond the explicit boundary would have faulted above
      start = callIndex
      moved = true
      break
    }
  }

  // The one gauge derivation: the FINAL slice, after every move — the
  // cut's running total is the algorithm's, never a stated number.
  const blocks = oldestFirst.slice(start)
  return { blocks, size: blocks.reduce((sum, block) => sum + budget.sizeOf(block), 0), evicted: start }
}

const isCheckpointPair = (block: Block): boolean =>
  block.provenance.kind === MACHINE_KIND && isJsonObject(block.provenance.data) && block.provenance.data["op"] === CHECKPOINT_OP

const establishingPair = (reader: BlockReader, result: BlockId): ReadonlySet<string> => {
  const pair = new Set<string>([result])
  const block = reader(result)
  if (block !== undefined && block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if (message.role === "tool_result") pair.add(message.call)
  }
  return pair
}

const resultCallOf = (block: Block): BlockId | undefined => {
  if (block.type !== MESSAGE_TYPE) return undefined
  const message = decodeMessage(block.payload)
  return message.role === "tool_result" ? message.call : undefined
}
