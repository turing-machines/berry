import type {Target} from './call.ts'
import type {Tool, ToolResult, ToolDelegation} from './tool.ts'
import type {ToolDefinition} from './tool-definition.ts'

// Retain the accepted callable surface when its external resource is absent.
// This implementation can only refuse a new attempt. It has no recovery method:
// absence cannot settle an earlier dispatch whose effects remain unknown.
export class UnavailableTool implements Tool {
  readonly definition: ToolDefinition
  readonly delegation: ToolDelegation | undefined
  readonly unavailable: string
  readonly #target: Target
  constructor(target: Target) {
    if (target.kind !== 'tool') throw new Error('Only external Tool resources can use a refusal binding')
    this.definition = target.definition
    this.delegation = target.delegation
    this.#target = target
    this.unavailable = 'Resource is unavailable: ' + target.id
  }
  async execute(_args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    call.signal.throwIfAborted()
    return {isError: true, content: {reason: 'resource_unavailable', target: this.#target.id,
      message: 'This resource is unavailable. This call dispatched no external operation. Continue with available capabilities or configure the original resource. This refusal says nothing about earlier uncertain attempts.'}}
  }
}
