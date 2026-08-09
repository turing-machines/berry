import { fault } from "../../core/fault.ts"
import { headNameFrom, toolNameFrom } from "../../core/names.ts"
import { resolveBlock, readBlockAddress } from "../../core/address.ts"
import type { SystoolDef } from "./shared.ts"
import { defaultAssistant, requireObjectInput } from "./shared.ts"

/**
 * sys_send (§4 Head IPC, §10): enqueue one addressed block on an open Head.
 * It resolves the address once, never copies the block, and does not merge
 * trajectories: the target lands the input at its next Step settlement.
 */
export const sendDef: SystoolDef = {
  contract: {
    name: toolNameFrom("sys_send"),
    description:
      "Send an addressed block to an open Head's input queue. to: HeadName. at: BlockAddress; omitted sends the assistant message emitted earlier in this same output. Delivery lands at the target's next Step; nothing is copied.",
    input: {
      type: "object",
      properties: {
        to: { type: "string", description: "target HeadName" },
        at: { description: "BlockAddress; omit for this output's assistant message" },
      },
      required: ["to"],
    },
    success: "enqueued",
  },

  admit: async (ctx, input) => {
    const record = requireObjectInput(input, "sys_send")
    if (typeof record["to"] !== "string") {
      throw fault("sys_send_input_invalid", {
        expected: "{ to: HeadName, at?: BlockAddress }",
        mend: "a HeadName addresses a Head; a BlockAddress addresses a block — they are different domains",
      })
    }
    const to = headNameFrom(record["to"])
    if (!(await ctx.view.headExists(to))) {
      throw fault("head_not_found", { head: to })
    }
    const state = await ctx.view.getHead(to)
    if (state !== undefined && state.status === "closed") {
      throw fault("head_closed", { head: to })
    }
    const readings: string[] = []
    let pin
    if (record["at"] === undefined) {
      pin = defaultAssistant(ctx, "sys_send")
    } else {
      const read = readBlockAddress(record["at"])
      readings.push(...read.readings)
      pin = await resolveBlock(ctx.view, read.value)
    }
    return { targets: { at: pin }, readings }
  },

  execute: async (ctx) => {
    const record = requireObjectInput(ctx.call.input, "sys_send")
    const to = headNameFrom(String(record["to"]))
    const pin = ctx.call.targets["at"]
    if (pin === undefined) throw fault("sys_send_pin_missing", { call: ctx.call.id })
    return {
      extension: { enqueued: { head: to, block: pin } },
      headChanges: [{ kind: "enqueue", name: to, blocks: [pin] }],
      wake: [to],
    }
  },
}
