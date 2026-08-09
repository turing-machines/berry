import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { Block } from "./block.ts"
import { MESSAGE_TYPE } from "./block.ts"
import { decodeMessage } from "./message.ts"
import type { BlockReader } from "./binding-view.ts"

/**
 * The exclusive Window boundary (§9.8): the addressed block with every
 * predecessor leaves the Window, and so does the call/result pair that
 * established it — setting a boundary never becomes the only visible
 * content above it. `establishedBy` is the sys_bind result carrying the
 * current `window/after` binding.
 */
export type WindowBoundary = Readonly<{
  block: BlockId
  establishedBy?: BlockId
}>

/** The composition-fixed size budget (§9.9): both the ceiling and the
 * measure are composition's; Machine only bounds. */
export type WindowBudget = Readonly<{
  max: number
  sizeOf: (block: Block) => number
}>

/**
 * The Window (§9.9): the first-parent history from the captured tip back
 * to the nearer of the `window/after` boundary and the size budget,
 * oldest first. An off-path or malformed boundary is a projection fault,
 * never a guessed one (§9.8). The size boundary lands only where §9.10
 * permits: a cut that would show a result without its call moves back to
 * the call; an explicit boundary that splits the pair faults; one
 * exchange that cannot fit faults composition and demands compaction.
 */
export const foldWindow = (
  reader: BlockReader,
  tip: BlockId,
  boundary: WindowBoundary | undefined,
  budget: WindowBudget | undefined,
): readonly Block[] => {
  const newestFirst: Block[] = []
  let sawBoundary = false
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    if (boundary !== undefined && cursor === boundary.block) {
      sawBoundary = true
      break
    }
    const block = reader(cursor)
    if (block === undefined) throw fault("graph_parent_unknown", { parent: cursor })
    newestFirst.push(block)
    cursor = block.parents[0]
  }
  if (boundary !== undefined && !sawBoundary) {
    throw fault("window_boundary_off_path", { boundary: boundary.block, tip })
  }

  let oldestFirst = newestFirst.reverse()
  if (boundary?.establishedBy !== undefined) {
    const pair = establishingPair(reader, boundary.establishedBy)
    oldestFirst = oldestFirst.filter((block) => !pair.has(block.id))
  }

  // §9.10: an explicit boundary that splits a call/result pair faults.
  const visible = new Set<string>(oldestFirst.map((b) => b.id))
  for (const block of oldestFirst) {
    const call = resultCallOf(block)
    if (call !== undefined && !visible.has(call)) {
      throw fault("window_boundary_splits_exchange", { result: block.id, call })
    }
  }

  if (budget === undefined) return oldestFirst

  // §9.9: the size boundary trims oldest-first at message granularity.
  let start = oldestFirst.length
  let used = 0
  while (start > 0) {
    const next = oldestFirst[start - 1] as Block
    const cost = budget.sizeOf(next)
    if (used + cost > budget.max && start !== oldestFirst.length) break
    used += cost
    start -= 1
  }

  // §9.10: a cut that would show a result without its call moves back to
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

  const window = oldestFirst.slice(start)
  const total = window.reduce((sum, block) => sum + budget.sizeOf(block), 0)
  if (total > budget.max && windowIsOneExchange(window)) {
    throw fault("window_exchange_oversized", { size: total, max: budget.max }) // §9.10
  }
  return window
}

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

const windowIsOneExchange = (window: readonly Block[]): boolean => {
  if (window.length === 0) return false
  const first = window[0] as Block
  if (first.type !== MESSAGE_TYPE) return false
  if (decodeMessage(first.payload).role !== "tool_call") return false
  const last = window[window.length - 1] as Block
  return resultCallOf(last) === first.id
}
