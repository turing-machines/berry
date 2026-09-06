import type { Json } from "../utils/json.ts"

export type ToolDefinition = Readonly<{
  name: string
  description: string
  parameters: Readonly<Record<string, Json>>
}>

export type GenerationItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }>
  | Readonly<{ kind: "call"; tool: string; arguments: Json }>

export type FinishReason = "stop" | "tool" | "limit"

export type Generation = Readonly<{
  items: readonly GenerationItem[]
  finishReason: FinishReason
}>

export type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; data: Uint8Array; mediaType: string }>

export type ContextMessage =
  | Readonly<{ role: "user"; content: readonly MessagePart[]; source?: "machine" }>
  | Readonly<{
      role: "assistant"
      content: readonly MessagePart[]
      calls?: readonly Readonly<{ id: string; tool: string; args: Json }>[]
    }>
  | Readonly<{ role: "tool"; call: string; address: string; content: readonly MessagePart[] }>

export type Context = Readonly<{
  request: string
  system: string
  messages: readonly ContextMessage[]
  tools: readonly ToolDefinition[]
  addresses: readonly string[]
}>

export interface Model {
  generate(context: Context, signal?: AbortSignal): Promise<Generation>
}
