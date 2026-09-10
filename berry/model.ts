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
  /** The limit's code beside its words: the provider's incomplete reason (max_output_tokens), the adapter's walls
   * (reasoning_wall, generation_wall) or the cut call (argument_cut); the record keeps it, so a fold or a replay reads
   * the cause as data and not by the spelling of the day. */
  cause?: string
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
/** reasoningWallMs bounds one generation's hidden reasoning in the budget's own unit: milliseconds from the request's
 * first byte out with nothing visible yet, hidden tokens streaming or nothing at all, beside the adapter's character
 * wall; whichever is crossed first ends it. The walls are clocks: they fall at their time whether the stream speaks. */
/** generationWallMs bounds the whole generation, hidden and visible alike, at the clock's reserve, so a return
 * still fits before the deadline whatever channel the model spent the clock in. */
export type GenerationOptions = Readonly<{ reasoningEffort?: ReasoningEffort; reasoningWallMs?: number; generationWallMs?: number }>

export interface Model {
  generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation>
}

/** The limit a generation carries when the wall fell with nothing visible, hidden reasoning or silence: the adapter
 * names it, the processor rejects with it and the governor reads it back, one spelling. The words carry the fact and
 * the road: the working goes into words, a note or one cheap observation, so a wall loses nothing. */
/** The cause codes the record keeps beside a rejection's words: the wall, and an empty stop, which is the wall's fact. */
export const REASONING_WALL_CAUSE = "reasoning_wall"
export const EMPTY_STOP_CAUSE = "empty"
export const CUT_WORDS_CAUSE = "cut"
export const REASONING_WALL_REASON = "nothing visible arrived within the wall, hidden reasoning or silence ran past it; reply with the next tool call or the answer directly: put the working into words, a store note or one cheap observation and decide from what it shows, so a wall loses nothing"
