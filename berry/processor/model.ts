import type { Json } from "./json.ts"

export type ToolDefinition = Readonly<{
  name: string
  description: string
  parameters: Json
}>

export type GenerationItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "call"; tool: string; arguments: Json }>

export type FinishReason = "stop" | "tool" | "limit"

export type Generation = Readonly<{
  items: readonly GenerationItem[]
  finishReason: FinishReason
}>

export type ContextMessage = Readonly<{
  role: "user" | "assistant" | "tool"
  content: string
  calls?: readonly Readonly<{ id: string; tool: string; arguments: Json }>[]
  call?: string
}>

export type Context = Readonly<{
  system: string
  argument?: Json
  messages: readonly ContextMessage[]
  tools: readonly ToolDefinition[]
  addresses: ReadonlySet<string>
}>

export interface Model {
  generate(context: Context, signal?: AbortSignal): Promise<Generation>
}
