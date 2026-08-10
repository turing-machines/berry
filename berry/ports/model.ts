import type { JsonValue } from "../core/json.ts"
import type { BlockId, Bytes } from "../core/codec.ts"
import type { ContentMessage, MessagePart, ToolCall, ToolResult } from "../core/message.ts"

/**
 * The Model port (§10). The port streams because text, audio, tool
 * fragments and media share no one response shape (§10.1), and `ModelEvent`
 * is the whole alphabet: text deltas, cumulative reasoning volume, call
 * fragments correlated by index, complete media units, and one terminal
 * `end` bearing the continuation carry or null. Faults are thrown, never
 * events. Adapters translate only between this shape and wire formats;
 * quirks stop there (§17.1), and the wire-to-record path transforms only
 * in the adapter's own declared absorber set (§10.17).
 */
export type ModelRef = Readonly<{ provider: string; model: string }>

export type ModelConfig = Readonly<{ model: ModelRef; params?: JsonValue }>

export type ModelEvent =
  | Readonly<{ kind: "text"; delta: string }>
  | Readonly<{ kind: "reasoning"; volume: number }>
  | Readonly<{ kind: "call"; index: number; tool: string; inputDelta: string }>
  | Readonly<{ kind: "media"; mediaType: string; bytes: Bytes }>
  | Readonly<{ kind: "end"; carry: JsonValue | null }>

/**
 * One Window message with its BlockId — Berry ids supply wire
 * correlation; provider-minted ids stay transient adapter state (§10.16).
 * Projection rides beside the decoded message, derived at context build
 * (§10.2/§15.9), so the adapter renders without reading a store: content
 * parts arrive with references projected, a `tool_result` arrives as the
 * enriched provider-facing value, and a `tool_call` renders from `tool`
 * and `input` alone (§14.6) — the shapes make a missing projection
 * unrepresentable.
 */
export type WindowMessage =
  | Readonly<{ id: BlockId; message: ContentMessage; projected: readonly MessagePart[] }>
  | Readonly<{ id: BlockId; message: ToolCall }>
  | Readonly<{ id: BlockId; message: ToolResult; rendered: JsonValue }>

/** A rendered tool declaration: exact schemas come only from the filtered
 * table (§17.8); rendering adds wording, never semantics (§17.3). */
export type ToolDeclaration = Readonly<{ name: string; description: string; input: JsonValue }>

/**
 * The composed context in the one §10.9 order: system region (identity,
 * Prefix entries, SURFACES), Window oldest to newest ending with the
 * prepared landings, the turn brief as the transient tail. Tools ride
 * beside the messages; no adapter reorders any of it.
 */
export type ModelContext = Readonly<{
  system: readonly MessagePart[]
  window: readonly WindowMessage[]
  brief: string
  tools: readonly ToolDeclaration[]
  carry: JsonValue | null
}>

export interface Model {
  generate(config: ModelConfig, context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent>
}
