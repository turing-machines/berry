import type { JsonValue } from "../core/json.ts"
import type { BlockId, Bytes } from "../core/codec.ts"
import type { ContentMessage, MessagePart, ToolCall, ToolResult } from "../core/message.ts"

/**
 * The Model port (§10). The port streams because text, audio, tool
 * fragments and media share no one response shape (§10.1), and `ModelEvent`
 * is the whole alphabet: text deltas, a content-neutral progress heartbeat,
 * cumulative reasoning and call-input token counts, call fragments correlated
 * by index, complete media units, and one terminal `end` bearing the continuation carry and the
 * provider-stated usage. Faults are thrown, never events. Adapters
 * translate only between this shape and wire formats; quirks stop there
 * (§17.1), and the wire-to-record path transforms only in the adapter's
 * own declared absorber set (§10.17).
 */
export type ModelRef = Readonly<{ provider: string; model: string }>

export type ModelConfig = Readonly<{ model: ModelRef; params?: JsonValue }>

/**
 * §10.10: the provider's own accounting of a pass — prompt tokens in,
 * completion tokens out, the reasoning share when the provider details
 * it. The one exact token truth this wire speaks; it arrives with the
 * stream's final chunk, so every live count is the adapter's estimate
 * and only `usage` is the provider's word.
 */
export type ModelUsage = Readonly<{ input: number; output: number; reasoning: number | null }>

/** §10.5: the wire dialect's refusal of media it has no shape for —
 * minted by adapters before any request, matched by Machine's ladder as
 * a deterministic compose-class teaching (§10.13). The shared floor both
 * may import. */
export const MODEL_MEDIA_UNSUPPORTED = "model_media_unsupported"

/** §10.13: the provider refused the request itself — a deterministic
 * 4xx, never the wire: an unchanged retry ends identically forever, so
 * the ladder teaches from the first strike instead of spinning (a live
 * machine spun model_transport on a 400 while the glass said "working").
 * Minted by the adapters' one classifier; matched by Machine's ladder. */
export const MODEL_REJECTED = "model_rejected"

/** `tokens` on `reasoning` and `call` is the pass-cumulative stream-side
 * estimate, minted by the one estimator in the wire dialect — the chat
 * wire streams no live counts (§10.10). Decode ignores it; the register
 * mirrors it. */
export type ModelEvent =
  | Readonly<{ kind: "text"; delta: string }>
  | Readonly<{ kind: "progress" }>
  | Readonly<{ kind: "reasoning"; tokens: number }>
  | Readonly<{ kind: "call"; index: number; tool: string; inputDelta: string; tokens: number }>
  | Readonly<{ kind: "media"; mediaType: string; bytes: Bytes }>
  | Readonly<{ kind: "end"; carry: JsonValue | null; usage: ModelUsage | null }>

/**
 * §10.3/§10.5: one materialized media unit — transient, never stored,
 * pure JSON (base64 `data`) so the composed context still passes the
 * redactor's one canonical text form (§11.16). It rides BESIDE the
 * compact reference, never replacing it: the model keeps the address to
 * name and re-read, and gains the bytes.
 */
export type MediaPart = Readonly<{ kind: "media"; mediaType: string; data: string; name?: string }>

export type ProjectedPart = MessagePart | MediaPart

/**
 * One Window message with its BlockId — Berry ids supply wire
 * correlation; provider-minted ids stay transient adapter state (§10.16).
 * Projection rides beside the decoded message, derived at context build
 * (§10.2/§15.9), so the adapter renders without reading a store: content
 * parts arrive with references projected — the prepared input's accepted
 * media materialized among them (§10.3) — a `tool_result` arrives as the
 * enriched provider-facing value with the continued read's media beside
 * it, and a `tool_call` renders from `tool` and `input` alone (§14.6) —
 * the shapes make a missing projection unrepresentable.
 */
export type WindowMessage =
  | Readonly<{ id: BlockId; message: ContentMessage; projected: readonly ProjectedPart[] }>
  | Readonly<{ id: BlockId; message: ToolCall }>
  | Readonly<{ id: BlockId; message: ToolResult; rendered: JsonValue; media?: readonly MediaPart[] }>

/** A rendered tool declaration: exact schemas come only from the filtered
 * table (§17.8); rendering adds wording, never semantics (§17.3). */
export type ToolDeclaration = Readonly<{ name: string; description: string; input: JsonValue }>

/**
 * The composed context in the one §10.9 order: system region (identity,
 * Prefix entries, SURFACES), Window oldest to newest ending with the
 * prepared deliveries, the turn brief as the transient tail. Tools ride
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
  /** §10.5: the selected model's input modalities as media-type
   * patterns — the adapter's own zoo knowledge (a table or the
   * provider's catalog), already narrowed to what its wire can carry
   * end-to-end, so the answer follows the ModelRef by construction and
   * switching `model/config` switches modalities with it. Absent
   * method or unknown model means text-only — Machine then
   * materializes nothing and descriptors stay compact. */
  modalities?(ref: ModelRef): Promise<readonly string[]>
  /** §9.5: the selected model's total context length in the model's
   * own unit (tokens) — the same zoo-knowledge law as `modalities`:
   * the answer follows the ModelRef by construction, so switching
   * `model/config` switches the window wall with it. Absent method or
   * unknown model means no declaration — the composition ceiling
   * stands alone. */
  contextWindow?(ref: ModelRef): Promise<number | undefined>
}
