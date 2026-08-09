import { fault, isFault } from "../../core/fault.ts"
import { toolNameFrom } from "../../core/names.ts"
import { processIdFromText } from "../../core/process.ts"
import { resolveBlock, readBlockAddress } from "../../core/address.ts"
import type { SystoolDef } from "./shared.ts"
import { SettleError, defaultAssistant, materializePipeBytes, requireObjectInput } from "./shared.ts"

/**
 * sys_stdin (§10): write materialized bytes to an active process stdin. It
 * writes one process stdin only, never RecordStore, and never signals EOF —
 * shutdown remains sys_stop. Head IPC belongs to sys_send, so a Head queue
 * and a Computer pipe cannot be confused.
 */
export const stdinDef: SystoolDef = {
  contract: {
    name: toolNameFrom("sys_stdin"),
    description:
      "Write an addressed block's bytes to an active process stdin. process: ProcessId from sys_exec. at: a blob, or a message with exactly one text or JSON part; omitted writes the assistant message emitted earlier in this output. Returns written: accepted byte count. EOF is not a write; stop the process with sys_stop.",
    input: {
      type: "object",
      properties: {
        process: { type: "string", description: "active ProcessId" },
        at: { description: "BlockAddress of the byte source" },
      },
      required: ["process"],
    },
    success: "written",
    capability: "computer",
  },

  admit: async (ctx, input) => {
    const record = requireObjectInput(input, "sys_stdin")
    if (typeof record["process"] !== "string") {
      throw fault("sys_stdin_input_invalid", { expected: "{ process: ProcessId, at?: BlockAddress }" })
    }
    const pid = processIdFromText(record["process"])
    ctx.processes.requireSession(pid)
    const readings: string[] = []
    let pin
    if (record["at"] === undefined) {
      pin = defaultAssistant(ctx, "sys_stdin")
    } else {
      const read = readBlockAddress(record["at"])
      readings.push(...read.readings)
      pin = await resolveBlock(ctx.view, read.value)
    }
    return { targets: { at: pin }, readings }
  },

  execute: async (ctx) => {
    const record = requireObjectInput(ctx.call.input, "sys_stdin")
    const pid = processIdFromText(String(record["process"]))
    const session = ctx.processes.requireSession(pid)
    const pin = ctx.call.targets["at"]
    if (pin === undefined) throw fault("sys_stdin_pin_missing", { call: ctx.call.id })
    const bytes = await materializePipeBytes(ctx.view, ctx.blobs, pin)
    try {
      const written = await session.writeStdin(bytes, ctx.signal)
      if (written !== bytes.byteLength) {
        // Partial acceptance is not a success postcondition (§10).
        throw new SettleError("indeterminate", {
          code: "stdin_partial_write",
          detail: { expected: bytes.byteLength, observed: written },
        })
      }
      return { extension: { written } }
    } catch (error) {
      if (error instanceof SettleError) throw error
      if (isFault(error) && error.fault.code === "process_stdin_closed") throw error
      // Bytes may have crossed the pipe boundary (§10).
      throw new SettleError("indeterminate", {
        code: "stdin_write_uncertain",
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  },
}
