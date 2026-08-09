import { fault } from "../../core/fault.ts"
import { toolNameFrom } from "../../core/names.ts"
import { BLOB_TYPE } from "../../core/block.ts"
import { decodeBlobPayload } from "../../core/blob.ts"
import type { SystoolDef } from "./shared.ts"
import { requireObjectInput, resolveAt } from "./shared.ts"

/**
 * How many bytes of a blob one read may put IN THE WINDOW.
 *
 * This is the only door through which bytes enter a pass verbatim, and it
 * had no wall: a live tape imported a 670 KB library and, one media type
 * away from being read as text, that whole file would have stood in the
 * next window — a context blown, a request refused, and no layer able to
 * say why. A window is a budget; one file must not own it.
 *
 * The wall is stated where the model can act on it, and the mending act is
 * named: bytes can be ADDRESSED without ever being read.
 */
const MAX_READ_BYTES = 65_536

/**
 * sys_read (§10): resolve one BlockAddress once and return exactly one
 * pinned `block` part. It never accepts a HeadName, walks a trajectory,
 * applies Window policy or reads a process stream; the result preserves the
 * ID and never copies the payload.
 */
export const readDef: SystoolDef = {
  contract: {
    name: toolNameFrom("sys_read"),
    description:
      "Read one addressed block. at: { block: \"sha256:…\" } pins an exact block; { ref: \"name\" } follows the current Ref. Returns one pinned block part whose content the next pass sees in full — so a blob larger than 64 KB is refused rather than shipped into your window; address such bytes instead of reading them.",
    input: {
      type: "object",
      properties: {
        at: { description: "BlockAddress: { block } or { ref }" },
      },
      required: ["at"],
    },
    success: "parts",
  },

  admit: async (ctx, input) => {
    const record = requireObjectInput(input, "sys_read")
    if (record["at"] === undefined) {
      throw fault("sys_read_input_invalid", {
        expected: "{ at: BlockAddress }",
        mend: "address the block to read; a HeadName is not a BlockAddress",
      })
    }
    const resolved = await resolveAt(ctx, record["at"])
    return { targets: { at: resolved.pin }, readings: resolved.readings }
  },

  execute: async (ctx) => {
    const pinned = ctx.call.targets["at"]
    if (pinned === undefined) throw fault("sys_read_pin_missing", { call: ctx.call.id })
    const block = await ctx.view.getBlock(pinned)
    if (block !== undefined && block.type === BLOB_TYPE) {
      const descriptor = decodeBlobPayload(block.payload)
      if (descriptor.size > MAX_READ_BYTES) {
        throw fault("blob_too_large_to_read", {
          block: pinned,
          mediaType: descriptor.mediaType,
          bytes: descriptor.size,
          limit: MAX_READ_BYTES,
          observed: "nothing was read: these bytes would stand in your next window whole, and there is not room for them",
          mend: "address the bytes instead of reading them — a package file names a block (path=<name> at=<block>) and loads without entering your window; to see PART of it, run a tool that reads a range",
        })
      }
    }
    return { extension: { parts: [{ kind: "block", block: pinned }] } }
  },
}
