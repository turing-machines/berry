import type { Json } from "./utils/json.ts"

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

/** The provider's own count of one generation's prompt and output tokens: the fill of the model's window, as the
 * model itself measured it. */
/** The provider's own count of a generation: input and output tokens; of the input, the tokens the provider served
 * from its cache, and of the output, the tokens of hidden reasoning, each when the provider says so. */
export type Usage = Readonly<{ input: number; output: number; cached?: number; reasoning?: number }>

export type Generation = Readonly<{
  items: readonly GenerationItem[]
  finishReason: FinishReason
  continuation?: Continuation
  usage?: Usage
  /** With finishReason limit: what the output limit cut, stated for the rejection that teaches. */
  limit?: string
  /** With the reasoning wall: the hidden reasoning that streamed before the wall, kept as data the rejection names,
   * so the next generation continues from what it holds instead of reasoning it again (2026-09-09: 74 walls in one
   * run discarded 8835 s of reasoning, 19 of them spiralling again on the same question). */
  hidden?: string
}>

export type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; data: Uint8Array; mediaType: string }>

export type ContextMessage =
  | Readonly<{ role: "user"; content: readonly MessagePart[] }>
  | Readonly<{ role: "user"; source: "machine"; observation?: true; rejection?: true; content: readonly MessagePart[] }>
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
  /** the return cycle keeps the prefix: the frame's last generation declares the same tools and accepts no call. */
  toolChoice?: "none"
  addresses: readonly string[]
}>

export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]
/** An omitted effort leaves the configured model default. An adapter resolves
 * a requested effort against the endpoint's capabilities. */
/** reasoningWallMs bounds one generation's hidden reasoning in the budget's own unit: milliseconds from its first
 * hidden token with nothing visible yet, beside the adapter's character wall; whichever is crossed first ends it. */
/** generationWallMs bounds the whole generation, hidden and visible alike, at the clock's reserve, so a return
 * still fits before the deadline whatever channel the model spent the clock in. */
export type GenerationOptions = Readonly<{ reasoningEffort?: ReasoningEffort; reasoningWallMs?: number; generationWallMs?: number }>

export interface Model {
  generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation>
}

/** The limit a generation carries when hidden reasoning ran past the wall with nothing visible: the adapter names it,
 * the processor rejects with it and the governor reads it back, one spelling. The words carry the road: the working
 * goes into words, a note or one cheap observation, so a wall loses nothing. */
export const REASONING_WALL_REASON = "hidden reasoning ran past the wall with nothing visible yet; reply with the next tool call or the answer directly: put the working into words, a store note or one cheap observation and decide from what it shows, so a wall loses nothing"
