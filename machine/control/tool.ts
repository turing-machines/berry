import type { Json } from '../history/value.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { Port } from '../ports/port.ts'

export type ToolResult = Readonly<{ isError: boolean; content: Json }>

export interface Tool {
  readonly definition: ToolDefinition
  execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal; port?: Port }>): Promise<ToolResult>
}
