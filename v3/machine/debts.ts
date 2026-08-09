import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import type { HeadState } from "../core/head.ts"
import { isFault } from "../core/fault.ts"
import type { HeadChange, RecordStore } from "../ports/record-store.ts"
import type { StepView } from "./step-view.ts"
import { failedResultBlock } from "./changes.ts"
import { derivedToolHead, mayTouchComputer, unfinishedCalls } from "./history.ts"
import { Fenced } from "./turn.ts"

/**
 * WHAT AN INTERRUPTED CALL SETTLES AS.
 *
 * A crash or an interrupt can leave a Head holding call blocks with no
 * terminal result. Those calls are debts: nothing may be composed over a
 * window that still shows an unanswered call, because a model reading it
 * cannot tell a call that is running from one that died. This hides the
 * one decision — how such a debt is closed — and nothing else.
 *
 * THE LAW: THE STATUS TELLS THE TRUTH ABOUT THE WORLD, NOT ABOUT US. A
 * call that never crossed an external boundary settles `cancelled`: it
 * did nothing and nothing of it survives. A call that MAY have touched
 * Computer settles `indeterminate`: the machine does not know what
 * happened out there, and saying "cancelled" would be a claim about a
 * world it cannot see. A model that reads `indeterminate` checks before
 * it retries; one that reads `cancelled` retries freely — the difference
 * is the whole point.
 *
 * A cancelled LLM-backed call also closes the temporary Head it was
 * driving: an orphaned Head is a line nobody will ever answer.
 */
export type DebtDeps = Readonly<{ records: RecordStore }>

export class Debts {
  private readonly deps: DebtDeps

  constructor(deps: DebtDeps) {
    this.deps = deps
  }

  /**
   * Settle every debt this Head carries, in one commit, and return the
   * Head as it now stands. Fencing comes first: a Head whose epoch moved
   * under us is not ours to settle.
   */
  async settle(head: HeadState, view: StepView): Promise<HeadState> {
    const open = await unfinishedCalls(view.getBlock, head.tip)
    if (open.length === 0) return head
    let tip = head.tip
    const blocks: Block[] = []
    const closes: HeadChange[] = []
    for (const debt of open) {
      const computer = await mayTouchComputer(view.getBlock, debt)
      const result = failedResultBlock(tip, debt.id, computer ? "indeterminate" : "cancelled", {
        code: "call_interrupted",
        detail: { call: debt.id },
      })
      blocks.push(result)
      tip = result.id
      const temp = derivedToolHead(debt.id)
      const tempState = await this.deps.records.getHead(view.snapshot, temp)
      if (tempState !== undefined && tempState.status === "open") {
        closes.push({ kind: "close", name: temp, expectedEpoch: tempState.epoch })
      }
    }
    try {
      await this.deps.records.commit({
        blocks,
        applyRefs: [],
        headChanges: [
          {
            kind: "advance",
            name: head.name,
            expectedTip: head.tip,
            expectedEpoch: head.epoch,
            nextTip: tip,
            dequeueCount: 0,
          },
          ...closes,
        ],
      })
    } catch (error) {
      if (isFault(error) && (error.fault.code === "head_conflict" || error.fault.code === "head_closed")) {
        throw new Fenced()
      }
      throw error
    }
    for (const block of blocks) view.addBlock(block)
    return { ...head, tip: tip as BlockId }
  }
}
