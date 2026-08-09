import { fault } from "../../core/fault.ts"
import type { BlockId } from "../../core/codec.ts"
import { type HeadName, headNameFrom, toolNameFrom } from "../../core/names.ts"
import { bindingKeyFrom } from "../../core/names.ts"
import { resolveBlock, readBlockAddress } from "../../core/address.ts"
import type { Block } from "../../core/block.ts"
import { createHeadState } from "../../core/head.ts"
import type { SystoolDef } from "./shared.ts"
import { requireObjectInput, requireRunnableEntry, resolveAt } from "./shared.ts"
import { bindPairBlocks, messageBlock } from "../changes.ts"
import { machineProvenance } from "../types.ts"
import { derivedRunHead } from "../history.ts"

/**
 * sys_run (§8, §10): start an addressed LLM entry on a new Head. The head
 * forks from the creation site, inherits BindingView through the first-parent
 * chain, and its Window begins after the setup: internal machine sys_bind
 * pairs bind prefix/task/entry to the pinned entry, prefix/head to a note
 * naming both heads and the reply path, and window/after to the preceding
 * setup tip. Head creation alone schedules no Step.
 */
const runName = (input: Readonly<{ [k: string]: unknown }>, callId: BlockId): HeadName =>
  typeof input["name"] === "string" ? headNameFrom(input["name"]) : derivedRunHead(callId)

export const runDef: SystoolDef = {
  contract: {
    name: toolNameFrom("sys_run"),
    description:
      "Start an addressed LLM entry on a new Head. at: the standing-prompt block (system/user/assistant message, or UTF-8 text blob). input: optional addressed block queued as its first input — without input the head waits silently. name: optional durable HeadName; omitted derives one. Reply flows back only through sys_send.",
    input: {
      type: "object",
      properties: {
        at: { description: "BlockAddress of the entry prompt" },
        input: { description: "optional BlockAddress queued as the first input" },
        name: { type: "string", description: "optional HeadName; must be unused" },
      },
      required: ["at"],
    },
    success: "head",
  },

  admit: async (ctx, input) => {
    const record = requireObjectInput(input, "sys_run")
    if (record["at"] === undefined) {
      throw fault("sys_run_input_invalid", { expected: "{ at: BlockAddress, input?, name? }" })
    }
    const entry = await resolveAt(ctx, record["at"])
    await requireRunnableEntry(ctx.view, entry.pin, "sys_run")
    const readings = [...entry.readings]
    let inputPin: BlockId | undefined
    if (record["input"] !== undefined) {
      const read = readBlockAddress(record["input"])
      readings.push(...read.readings)
      inputPin = await resolveBlock(ctx.view, read.value)
    }
    if (typeof record["name"] === "string") {
      const name = headNameFrom(record["name"])
      if (ctx.view.isPredictedHead(name) || (await ctx.view.getHead(name)) !== undefined) {
        throw fault("head_name_used", {
          head: name,
          mend: "Head names are durable identities; pick an unused name or omit name to derive one",
        })
      }
    }
    return {
      targets: { at: entry.pin, ...(inputPin !== undefined ? { input: inputPin } : {}) },
      readings,
      predict: (view, callId) => view.predictHead(runName(record, callId)),
    }
  },

  execute: async (ctx) => {
    const record = requireObjectInput(ctx.call.input, "sys_run")
    const entry = ctx.call.targets["at"]
    if (entry === undefined) throw fault("sys_run_pin_missing", { call: ctx.call.id })
    const name = runName(record, ctx.call.id)
    const inputPin = ctx.call.targets["input"]

    // Setup chain on the new trajectory, forked at the creation site.
    const blocks: Block[] = []
    const entryPair = bindPairBlocks(
      ctx.call.id,
      { key: bindingKeyFrom("prefix/task/entry"), at: { block: entry } },
      entry,
      "run",
    )
    blocks.push(entryPair.call, entryPair.result)

    const note = messageBlock(
      {
        role: "system",
        parts: [
          {
            kind: "text",
            text:
              `You are head "${name}", started by head "${ctx.head}". ` +
              `Nothing you produce is delivered anywhere by itself. ` +
              `To reply, call sys_send with to: "${ctx.head}" and an addressed block.`,
          },
        ],
      },
      machineProvenance("run"),
      entryPair.tip,
    )
    blocks.push(note)
    const notePair = bindPairBlocks(
      note.id,
      { key: bindingKeyFrom("prefix/head"), at: { block: note.id } },
      note.id,
      "run",
    )
    blocks.push(notePair.call, notePair.result)

    const windowPair = bindPairBlocks(
      notePair.tip,
      { key: bindingKeyFrom("window/after"), at: { block: notePair.tip } },
      notePair.tip,
      "run",
    )
    blocks.push(windowPair.call, windowPair.result)

    const state = {
      ...createHeadState(name, windowPair.tip),
      inputQueue: inputPin !== undefined ? [inputPin] : [],
    }
    return {
      extension: { head: name },
      preBlocks: blocks,
      headChanges: [{ kind: "create", state }],
      ...(inputPin !== undefined ? { wake: [name] } : {}),
    }
  },
}
