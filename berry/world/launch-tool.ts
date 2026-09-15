import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"

export const LAUNCH_DEFINITION: ToolDefinition = Object.freeze({
  name: "launch",
  description: "Start an independent language computation with the addressed instructions and initial args. Returns its sessid immediately; use send to exchange values. The machine owns its lifetime, so it may outlive your return. Use call for a child computation whose result belongs to your invocation.",
  parameters: {
    type: "object", additionalProperties: false, required: ["tool", "args"],
    properties: { tool: { type: "string", pattern: REFERENCE_PATTERN }, args: {} },
  },
})

export class LaunchTool implements Tool {
  readonly definition = LAUNCH_DEFINITION
  readonly #launch: (invocation: ToolInvocation, target: Address, argument: Address) => Promise<Address>
  constructor(launch: (invocation: ToolInvocation, target: Address, argument: Address) => Promise<Address>) { this.#launch = launch }
  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    signal?.throwIfAborted()
    const args = argumentObject(memory, invocation.argument, this.definition)
    const target = argumentEdge(memory, invocation.argument, args["tool"], "launch.tool")
    if (args["args"] === undefined) throw new Error("launch.args is required")
    const argument = appendValue(memory, args["args"], "launch.args", (value, path) => { argumentEdge(memory, invocation.argument, value, path) })
    return this.#launch(invocation, target, argument)
  }
}
