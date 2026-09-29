import type { Json } from '../memory/value.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { Port } from '../ports/port.ts'

export type ToolResult = Readonly<{ isError: boolean; content: Json }>

export interface Tool {
  readonly definition: ToolDefinition
  // Synchronous projection of this owner's existing facts for one accepted call.
  // Must not perform IO, mutate state, or expose unrelated resources/secrets.
  observe?(callId: string): Json | undefined
  // Thrown Error messages/codes/causes become bounded recorded diagnostics.
  // Sanitize external SDK errors here, as with ordinary ToolResult content.
  // Throwing leaves effects unknown; only an explicit result describes success/failure.
  execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal; port?: Port }>): Promise<ToolResult>
}
