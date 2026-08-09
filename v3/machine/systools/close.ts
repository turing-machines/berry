import { fault } from "../../core/fault.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom, toolNameFrom } from "../../core/names.ts"
import type { Block } from "../../core/block.ts"
import type { HeadChange } from "../../ports/record-store.ts"
import type { ExecuteContext, SystoolDef } from "./shared.ts"
import { requireObjectInput } from "./shared.ts"
import { failedResultBlock } from "../changes.ts"
import { mayTouchComputer, unfinishedCalls } from "../history.ts"

/**
 * sys_close (§4, §10): close a Head. Closure fences work, terminalizes its
 * committed unfinished calls atomically and preserves queued inputs. A Head
 * owning an active persistent ProcessSession cannot close. Self-close commits
 * its own successful result in the closing transaction.
 */
export const closeDef: SystoolDef = {
  contract: {
    name: toolNameFrom("sys_close"),
    description:
      "Close a Head. Further advancement stops; queued inputs stay readable; the trajectory is never removed. Faults while the Head owns an active persistent process — stop it first with sys_stop.",
    input: {
      type: "object",
      properties: {
        head: { type: "string", description: "HeadName to close" },
      },
      required: ["head"],
    },
    success: "closed",
  },

  admit: async (ctx, input) => {
    const record = requireObjectInput(input, "sys_close")
    if (typeof record["head"] !== "string") {
      throw fault("sys_close_input_invalid", { expected: "{ head: HeadName }" })
    }
    const head = headNameFrom(record["head"])
    if (head !== ctx.head) {
      const state = await ctx.view.getHead(head)
      if (state === undefined) throw fault("head_not_found", { head })
      if (state.status === "closed") throw fault("head_closed", { head })
    }
    if (ctx.processes.hasActiveFor(head)) {
      throw fault("head_has_active_process", {
        head,
        mend: "stop the persistent process with sys_stop before closing its Head",
      })
    }
    return { targets: {}, readings: [] }
  },

  execute: async (ctx: ExecuteContext) => {
    const record = requireObjectInput(ctx.call.input, "sys_close")
    const head = headNameFrom(String(record["head"]))
    if (ctx.processes.hasActiveFor(head)) {
      throw fault("head_has_active_process", { head })
    }
    if (head === ctx.head) {
      // The executor commits result + closure in one transaction and
      // terminalizes only the other unfinished calls (§10).
      return { extension: { closed: head }, selfClose: true }
    }
    const state = await ctx.view.getHead(head)
    if (state === undefined) throw fault("head_not_found", { head })
    if (state.status === "closed") throw fault("head_closed", { head })

    // Terminalize that Head's committed unfinished calls atomically (§4).
    const unfinished = await unfinishedCalls(ctx.view.getBlock, state.tip)
    const terminal: Block[] = []
    let tip: BlockId = state.tip
    for (const open of unfinished) {
      const computer = await mayTouchComputer(ctx.view.getBlock, open)
      const block = failedResultBlock(
        tip,
        open.id,
        computer ? "indeterminate" : "cancelled",
        { code: "head_closing", detail: { head } },
      )
      terminal.push(block)
      tip = block.id
    }
    const change: HeadChange =
      terminal.length === 0
        ? { kind: "close", name: head, expectedEpoch: state.epoch }
        : {
            kind: "advance",
            name: head,
            expectedTip: state.tip,
            expectedEpoch: state.epoch,
            nextTip: tip,
            dequeueCount: 0,
            close: true,
          }
    return {
      extension: { closed: head },
      preBlocks: terminal,
      headChanges: [change],
    }
  },
}
