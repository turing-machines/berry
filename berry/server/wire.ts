/** Public transport shapes. This file has no imports by law. */

export type WireJson = null | boolean | number | string | readonly WireJson[] | { readonly [key: string]: WireJson }

export type WireTool = Readonly<{
  name: string
  description: string
  parameters: WireJson
}>

export type WirePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; mediaType: string }>

export type WireInputPart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; data: string; mediaType: string }>

export type WireMessage =
  | Readonly<{ role: "user"; content: readonly WirePart[] }>
  | Readonly<{
      role: "assistant"
      content: readonly WirePart[]
      calls?: readonly Readonly<{ id: string; tool: string; args: WireJson }>[]
    }>
  | Readonly<{ role: "tool"; call: string; value: string; content: readonly WirePart[] }>

export type WireContext = Readonly<{
  system: string
  argument: Readonly<{ address: string; json?: WireJson }>
  messages: readonly WireMessage[]
  tools: readonly WireTool[]
  addresses: readonly string[]
}>

export type WireBlock = Readonly<{
  address: string
  data: string
  edges: readonly string[]
}>

export type TracePage = Readonly<{
  head: string
  busy: boolean
  terminal: boolean
}>

export type Notification =
  | Readonly<{ kind: "head"; head: string }>
  | Readonly<{ kind: "activity"; busy: boolean }>
  | Readonly<{ kind: "heartbeat" }>

export type WireFault = Readonly<{ fault: Readonly<{ code: string; hint?: string }> }>

export const HEARTBEAT_MS = 15_000
export const HEARTBEAT_TIMEOUT_MS = HEARTBEAT_MS * 3
