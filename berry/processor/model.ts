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

/** Opaque model protocol state, associated with exactly one assistant generation. */
export type Continuation = Readonly<{ data: Uint8Array; mediaType: string }>

export type Generation = Readonly<{
  items: readonly GenerationItem[]
  finishReason: FinishReason
  continuation?: Continuation
}>

export type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; data: Uint8Array; mediaType: string }>

export type ContextMessage =
  | Readonly<{ role: "system"; content: readonly MessagePart[]; source: "machine" }>
  | Readonly<{ role: "user"; content: readonly MessagePart[] }>
  | Readonly<{ role: "user"; source: "machine"; call: string; address: string; content: readonly MessagePart[] }>
  | Readonly<{
      role: "assistant"
      content: readonly MessagePart[]
      continuation?: Continuation & Readonly<{ address: string }>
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
