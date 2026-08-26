import type { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"

export type ToolDefinition = Readonly<{
  name: string
  description: string
  parameters: Json
}>

/** One outside request after Processor has resolved every explicit address
 * value. The relation contains only references written in this call, never
 * the computation's full visible table. */
export type ToolRequest = Readonly<{
  output: Address
  at: number
  tool: string
  args: Json
  references: ReadonlyMap<string, Address>
}>

export interface HeadPort {
  read(): Address | undefined
  write(address: Address): void
}

export interface ToolAnswerPort {
  readonly content: Content
  commit(): void
  abandon(): void
}

export interface ToolPort {
  readonly definitions: readonly ToolDefinition[]
  answer(request: ToolRequest, signal?: AbortSignal): Promise<ToolAnswerPort>
}

export interface LogPort {
  trace(message: string, data?: unknown): void
  info(message: string, data?: unknown): void
  warn(message: string, data?: unknown): void
  fault(message: string, data?: unknown): void
}
