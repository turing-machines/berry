import type { Address } from "../memory/address.ts"
import type { Content } from "./record.ts"
import type { Value } from "./value.ts"

export type Tool = Readonly<{
  name: string
  description: string
  parameters: Value
}>

export type ModelItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "call"; tool: string; arguments: Value }>

export type ModelResponse = Readonly<{
  status: "completed" | "incomplete" | "refused"
  items: readonly ModelItem[]
}>

export type Message = Readonly<{
  address: Address
  role: "user" | "assistant" | "tool"
  content: string
  calls?: readonly Readonly<{ id: string; tool: string; arguments: Value }>[]
  call?: string
  error?: boolean
}>

export type Context = Readonly<{
  system: Readonly<{ address: Address; text: string }>
  argument?: Value
  messages: readonly Message[]
  tools: readonly Tool[]
  addresses: ReadonlySet<string>
}>

export interface Model {
  respond(context: Context, signal?: AbortSignal): Promise<ModelResponse>
}

export type WorldRequest = Readonly<{
  output: Address
  slot: number
  tool: string
  arguments: Value
  references: readonly Address[]
}>

export interface World {
  readonly tools: readonly Tool[]
  invoke(request: WorldRequest, signal?: AbortSignal): Promise<Content>
}

export interface Head {
  read(): Address | undefined
  write(address: Address): void
}
