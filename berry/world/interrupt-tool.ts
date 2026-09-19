import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { argumentEdge, argumentObject, INTERRUPT_NAME, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"

export const INTERRUPT_DEFINITION: ToolDefinition = Object.freeze({
  name: INTERRUPT_NAME,
  description: "Stop a task of this machine on the person's word: its work is cut at once and it ends cancelled, reporting no result. Name the task by its sessid as the sessions list shows it; a reason, in a few words, stays with the record. A call is never interrupted this way: it ends when the person hangs up.",
  parameters: {
    type: "object", additionalProperties: false, required: ["session"],
    properties: { session: { type: "string", pattern: REFERENCE_PATTERN }, reason: { type: "string" } },
  },
})

export type InterruptSession = (invocation: ToolInvocation, session: Address, reason: string | undefined) => Promise<Address>

/** The line's word for the one road that interrupts a session: the person's Stop, a task's Stop and this tool end in
 * the same place. Syntax and argument authority live at the tool boundary; what may be interrupted is the sessions'. */
export class InterruptTool implements Tool {
  readonly definition = INTERRUPT_DEFINITION
  readonly #interrupt: InterruptSession

  constructor(interrupt: InterruptSession) { this.#interrupt = interrupt }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    signal?.throwIfAborted()
    const args = argumentObject(memory, invocation.argument, this.definition)
    const session = argumentEdge(memory, invocation.argument, args["session"], "interrupt.session")
    const reason = typeof args["reason"] === "string" && args["reason"].trim() !== "" ? args["reason"].trim() : undefined
    return this.#interrupt(invocation, session, reason)
  }
}
