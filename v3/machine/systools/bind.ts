import { fault } from "../../core/fault.ts"
import { SYS_BIND, encodeBindingRecord, isPrefixKey, readBindInput } from "../../core/binding.ts"
import { resolveBlock } from "../../core/address.ts"
import { BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import { decodeMessage } from "../../core/message.ts"
import type { SystoolDef } from "./shared.ts"

/**
 * sys_bind (§6, §10): bind or clear one trajectory-local key. Values are
 * stored verbatim; there is no secret side channel, no work started, no
 * Computer I/O. Reserved keys read charitably; a refusal teaches the mending
 * act, including the Ref/Binding split.
 */
export const bindDef: SystoolDef = {
  contract: {
    name: SYS_BIND,
    description:
      "Bind or clear one trajectory-local key. value: null clears; value sets inline state; at addresses a block. Reserved projections: prefix/* (standing system content), tools/* (tool declarations), window/after (window boundary), llm/config (model selection). All other keys are inert stored state.",
    input: {
      type: "object",
      properties: {
        key: { type: "string", description: "BindingKey, e.g. prefix/task or tools/search" },
        value: { description: "inline JSON value; null clears the key" },
        at: { description: "BlockAddress" },
      },
      required: ["key"],
    },
    success: "binding",
  },

  admit: async (ctx, input) => {
    const read = readBindInput(input)
    const record = read.value
    if (record.at === undefined) {
      return { targets: {}, readings: read.readings }
    }
    const pin = await resolveBlock(ctx.view, record.at)
    // Teach the projection contract at admission: a prefix entry must be
    // standing content, not a tool record (§6).
    if (isPrefixKey(record.key)) {
      const block = await ctx.view.getBlock(pin)
      if (block !== undefined && block.type === MESSAGE_TYPE) {
        const message = decodeMessage(block.payload)
        if (message.role === "tool_call" || message.role === "tool_result") {
          throw fault("sys_bind_input_invalid", {
            key: record.key,
            expected: "a system/user/assistant message or UTF-8 blob as standing prompt content",
            observed: message.role,
            mend: "prefix/* changes this trajectory's standing prompt; naming a block for a later sys_run is sys_ref",
          })
        }
      } else if (block !== undefined && block.type !== BLOB_TYPE) {
        throw fault("sys_bind_input_invalid", {
          key: record.key,
          expected: "a system/user/assistant message or UTF-8 blob",
          observed: block.type,
        })
      }
    }
    return { targets: { at: pin }, readings: read.readings }
  },

  execute: async (ctx) => {
    const record = readBindInput(ctx.call.input).value
    return { extension: { binding: encodeBindingRecord(record) } }
  },
}
