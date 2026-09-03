import type { Value } from "./value.ts"

export type Tool = Readonly<{
  name: string
  description: string
  parameters: Value
}>

export type ModelItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "call"; tool: string; arguments: Value }>

export type ModelReason = "stop" | "tool" | "limit"

export type ModelResponse = Readonly<{
  items: readonly ModelItem[]
  reason: ModelReason
}>

export type Message = Readonly<{
  role: "user" | "assistant" | "tool"
  content: string
  calls?: readonly Readonly<{ id: string; tool: string; arguments: Value }>[]
  call?: string
}>

export type Context = Readonly<{
  system: string
  argument?: Value
  messages: readonly Message[]
  tools: readonly Tool[]
  addresses: ReadonlySet<string>
}>

export interface Model {
  respond(context: Context, signal?: AbortSignal): Promise<ModelResponse>
}
