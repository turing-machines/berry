import type { Hash } from "../tape/hash.ts"
import type { Content, HeadId } from "../tape/block.ts"
import { reservedHead } from "../tape/block.ts"
import type { Machine } from "../machine/machine.ts"
import type { Port } from "./port.ts"

/**
 * The debt program (§6): the answer returns by closure delivery — a
 * program over the tape, never step mechanics. When a child head
 * terminates (closes), the address of its final answer is delivered to
 * its parent as an input with a typed block part, so the exposure law
 * carries the whole answer closure into the parent's graph.
 *
 * The parent is read from the graph itself: the child's boot block points
 * its first parent at the caller's trace — the Wheeler address, written
 * at birth. A root head has no such edge and returns to nobody: the
 * world reads the tape itself.
 *
 * Delivery is exactly-once by construction: the delivery record is a
 * deterministic function of the child's trace, so a replay collapses
 * into the same address — the tape is the ledger, and a crash between
 * the close and the delivery heals on the next sweep, no bookkeeping.
 */

/** Walk the chain from tip to the boot block. */
const walkTo = (machine: Machine, tip: Hash, kind: "boot"): Hash | undefined => {
  let cursor: Hash | undefined = tip
  while (cursor !== undefined) {
    const block = machine.read(cursor)
    if (block === undefined) return undefined
    if (block.body.kind === kind) return block.id
    cursor = block.parents[0]
  }
  return undefined
}

/** The Wheeler address: the caller whose trace the child's boot extends. */
const parentOf = (machine: Machine, child: HeadId): HeadId | undefined => {
  const state = machine.headOf(child)
  if (state === undefined) return undefined
  const bootId = walkTo(machine, state.tip, "boot")
  if (bootId === undefined) return undefined
  const base = machine.read(bootId)?.parents[0]
  if (base === undefined) return undefined
  const parent = machine.read(base)?.head
  if (parent === undefined || parent === child || reservedHead(parent as string)) return undefined
  return machine.headOf(parent) === undefined ? undefined : parent
}

/** The final answer: the last output that said anything, else the tip. */
const finalOf = (machine: Machine, child: HeadId): Hash | undefined => {
  const state = machine.headOf(child)
  if (state === undefined) return undefined
  let cursor: Hash | undefined = state.tip
  while (cursor !== undefined) {
    const block = machine.read(cursor)
    if (block === undefined) break
    if (block.body.kind === "output" && block.body.completion.content.length > 0) return block.id
    if (block.body.kind === "boot") break
    cursor = block.parents[0]
  }
  return state.tip
}

/** Deliver one terminated child's answer closure to its parent. Replay is
 * a dedup no-op; a missing parent or a closed parent returns quietly. */
export const deliverTermination = (machine: Machine, port: Port, child: HeadId): boolean => {
  const state = machine.headOf(child)
  if (state === undefined || state.status !== "closed") return false
  const parent = parentOf(machine, child)
  if (parent === undefined) return false
  if (machine.headOf(parent)?.status !== "open") return false
  const final = finalOf(machine, child)
  if (final === undefined) return false
  const content: Content = [
    { kind: "json", value: { returned: child as string, final: final as string, note: "load the final address to read the answer; its closure follows" } },
    { kind: "block", block: final },
  ]
  port.deliver(parent, content, "process")
  return true
}

/** The sweep: every terminated child returns — run at power-on to heal any
 * crash between a close and its delivery, and any time after. */
export const sweepDebts = (machine: Machine, port: Port): number => {
  let delivered = 0
  for (const head of machine.heads()) {
    if (deliverTermination(machine, port, head)) delivered += 1
  }
  return delivered
}
