import { fault } from "../../core/fault.ts"
import { SYS_REF, readRefInput } from "../../core/ref.ts"
import { refNameFrom } from "../../core/names.ts"
import { resolveBlock } from "../../core/address.ts"
import { isJsonObject } from "../../core/json.ts"
import type { SystoolDef } from "./shared.ts"
import { defaultAssistant, requireObjectInput } from "./shared.ts"

/**
 * sys_ref (§5, §10): set or clear a durable movable block name. Without
 * `at` it binds the assistant block emitted earlier in the same Step, so an
 * LLM can produce content, name it and use the name without a hash available
 * before commit. The successful result's exact `ref` field, listed in
 * `applyRefs` of the same commit, is the sole source of the applied state.
 */
export const refDef: SystoolDef = {
  contract: {
    name: SYS_REF,
    description:
      "Set or clear a durable block name. name: RefName. at: BlockAddress to name; null clears; omitted names the assistant message emitted earlier in this same output.",
    input: {
      type: "object",
      properties: {
        name: { type: "string", description: "RefName, e.g. code/search" },
        at: { description: "BlockAddress, null to clear, omit for this output's assistant message" },
      },
      required: ["name"],
    },
    success: "ref",
  },

  admit: async (ctx, input) => {
    const read = readRefInput(input)
    const { name, at } = read.value
    if (at === null) {
      return {
        targets: {},
        readings: read.readings,
        predict: (view) => view.overlayRef(name, null),
      }
    }
    const pin = at === undefined ? defaultAssistant(ctx, "sys_ref") : await resolveBlock(ctx.view, at)
    return {
      targets: { at: pin },
      readings: read.readings,
      predict: (view) => view.overlayRef(name, pin),
    }
  },

  execute: async (ctx) => {
    const input = requireObjectInput(ctx.call.input, "sys_ref")
    const nameRaw = input["name"]
    if (typeof nameRaw !== "string") throw fault("sys_ref_pin_missing", { call: ctx.call.id })
    const name = refNameFrom(nameRaw)
    const isClear = isJsonObject(input) && input["at"] === null
    const pinned = ctx.call.targets["at"]
    if (!isClear && pinned === undefined) throw fault("sys_ref_pin_missing", { call: ctx.call.id })
    return {
      extension: { ref: { name, block: isClear ? null : pinned! } },
      applyRefsSelf: true,
    }
  },
}
