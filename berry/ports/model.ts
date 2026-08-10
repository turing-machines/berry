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

/** §10.5: do the declared modalities accept these bytes as model input?
 * No modalities means a text-only model — nothing materializes. */
export const mediaAccepted = (modalities: readonly string[] | undefined, mediaType: string): boolean => {
  if (modalities === undefined) return false
  const observed = mediaType.toLowerCase().split(";")[0]?.trim() ?? ""
  return modalities.some((pattern) => {
    const claim = pattern.toLowerCase().trim()
    if (claim === observed) return true
    return claim.endsWith("/*") && observed.startsWith(claim.slice(0, -1))
  })
}

export type ModelEvent =
  | Readonly<{ kind: "text"; delta: string }>
  | Readonly<{ kind: "reasoning"; volume: number }>
  | Readonly<{ kind: "call"; index: number; tool: string; inputDelta: string }>
  | Readonly<{ kind: "media"; mediaType: string; bytes: Bytes }>
  | Readonly<{ kind: "end"; carry: JsonValue | null }>

/**
 * §10.3/§10.5: one materialized media unit — transient, never stored,
 * pure JSON (base64 `data`) so the composed context still passes the
 * redactor's one canonical text form (§11.16). It rides BESIDE the
 * compact reference, never replacing it: the model keeps the address to
 * name and re-read, and gains the bytes.
 */
export type MediaPart = Readonly<{ kind: "media"; mediaType: string; data: string; name?: string }>

export type ProjectedPart = MessagePart | MediaPart

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

/** The one byte→base64 encoding of a MediaPart's `data` — beside the
 * carrier it feeds, host-neutral so Machine stays free of platform byte
 * APIs; the host's native encoder serves when present. */
export const bytesToBase64 = (bytes: Bytes): string => {
  const host = (globalThis as { Buffer?: { from(source: Uint8Array): { toString(encoding: string): string } } }).Buffer
  if (host !== undefined) return host.from(bytes).toString("base64")
  const chunks: string[] = []
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at] as number
    const b = bytes[at + 1]
    const c = bytes[at + 2]
    chunks.push(
      BASE64[a >> 2] as string,
      BASE64[((a & 3) << 4) | ((b ?? 0) >> 4)] as string,
      b === undefined ? "=" : (BASE64[((b & 15) << 2) | ((c ?? 0) >> 6)] as string),
      c === undefined ? "=" : (BASE64[c & 63] as string),
    )
  }
  return chunks.join("")
}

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
  /** §10.5: the selected model's input modalities as media-type
   * patterns — the adapter's own zoo knowledge (a table or the
   * provider's catalog), already narrowed to what its wire can carry
   * end-to-end, so the answer follows the ModelRef by construction and
   * switching `model/config` switches modalities with it. Absent
   * method or unknown model means text-only — Machine then
   * materializes nothing and descriptors stay compact. */
  modalities?(ref: ModelRef): Promise<readonly string[]>
}
