import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"

export const SEND_DEFINITION: ToolDefinition = Object.freeze({
  name: "send",
  description: "Deliver a value to another open computation in this machine. Use caller for your invoking or launching computation, or, when you have none, for the computation whose message you are answering; or a visible sessid/frame address. Delivery is acknowledged immediately; it is not task completion and creates no automatic reply. Send work to its longer-lived owner when it must survive your return. A finished computation cannot receive messages; the main chat remains available between turns. value follows ordinary value/reference notation.",
  parameters: {
    type: "object", additionalProperties: false, required: ["to", "value"],
    properties: { to: { anyOf: [{ const: "caller" }, { type: "string", pattern: REFERENCE_PATTERN }] }, value: {} },
  },
})

export type DeliverMessage = (invocation: ToolInvocation, to: Address | "caller", value: Address) => Promise<Address>

/** Syntax and argument authority live at the tool boundary. Only Machine can
 * commit delivery, since it owns the selected execution tree. */
export class MessageTool implements Tool {
  readonly definition = SEND_DEFINITION
  readonly #deliver: DeliverMessage

  constructor(deliver: DeliverMessage) { this.#deliver = deliver }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    signal?.throwIfAborted()
    const args = argumentObject(memory, invocation.argument, this.definition)
    const to = args["to"] === "caller" ? "caller" : argumentEdge(memory, invocation.argument, args["to"], "send.to")
    if (args["value"] === undefined) throw new Error("send.value is required")
    const value = appendValue(memory, args["value"], "send.value", (value, path) => { argumentEdge(memory, invocation.argument, value, path) })
    return this.#deliver(invocation, to, value)
  }
}
