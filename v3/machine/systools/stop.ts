import { fault } from "../../core/fault.ts"
import { toolNameFrom } from "../../core/names.ts"
import { processIdFromText } from "../../core/process.ts"
import type { SystoolDef } from "./shared.ts"
import { SettleError, requireObjectInput } from "./shared.ts"

/**
 * sys_stop (§10): stop a Computer process through the one lifecycle
 * sequence — close stdin, wait, escalate — while the drain keeps running.
 * Success commits only after the exit record and its delivery are durable;
 * a lost record yields indeterminate, never a successful stop.
 */
export const stopDef: SystoolDef = {
  contract: {
    name: toolNameFrom("sys_stop"),
    description:
      "Stop an active Computer process: closes stdin, waits a grace period, escalates if needed. Succeeds only once the exit record is durable. process: ProcessId from sys_exec.",
    input: {
      type: "object",
      properties: {
        process: { type: "string", description: "active ProcessId" },
      },
      required: ["process"],
    },
    success: "stopped",
    capability: "computer",
  },

  admit: async (ctx, input) => {
    const record = requireObjectInput(input, "sys_stop")
    if (typeof record["process"] !== "string") {
      throw fault("sys_stop_input_invalid", { expected: "{ process: ProcessId }" })
    }
    const pid = processIdFromText(record["process"])
    ctx.processes.requireSession(pid)
    return { targets: {}, readings: [] }
  },

  execute: async (ctx) => {
    const record = requireObjectInput(ctx.call.input, "sys_stop")
    const pid = processIdFromText(String(record["process"]))
    const session = ctx.processes.session(pid)
    if (session === undefined) {
      throw fault("process_not_active", { process: pid })
    }
    const end = await session.stop()
    if (end.kind === "lost") {
      throw new SettleError("indeterminate", {
        code: "process_lost",
        detail: { process: pid, expected: "a recorded exit proves termination; lost records uncertainty" },
      })
    }
    return { extension: { stopped: pid } }
  },
}
