import type { JsonValue } from "../core/json.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import type { ToolName } from "../core/names.ts"

/**
 * The LLM port (§7). The port is streaming because text tokens, audio
 * chunks, tool-call fragments and generated media do not share one response
 * shape. The adapter owns authentication, provider wire format and quirks;
 * Core and Machine never see them.
 */
export type ModelRef = Readonly<{
  provider: string
  model: string
}>

export type LlmConfig = Readonly<{
  model: ModelRef
  params?: JsonValue
}>

/** One projected part of a context message. Historical blob references stay
 * compact descriptors; selected blobs materialize as media (§7). */
export type LlmPart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: JsonValue }>
  | Readonly<{ kind: "structured"; block: BlockId; view: JsonValue }>
  | Readonly<{ kind: "media"; block: BlockId; blob: BlobId; mediaType: string; bytes: Bytes }>
  /** The addressable block id only: byte-store keys are storage plumbing and
   * never surface to the model — a projected second hash namespace invites
   * addressing bytes as blocks (§7). */
  | Readonly<{ kind: "descriptor"; block: BlockId; mediaType: string; size: number }>

/** Provider-neutral context messages preserving the five canonical roles
 * (§13): adapters may adapt representation but cannot erase the
 * tool_call/tool_result identity. Berry BlockIds supply wire correlation. */
export type LlmMessage =
  | Readonly<{ role: "system" | "user" | "assistant"; parts: readonly LlmPart[] }>
  | Readonly<{
      role: "tool_call"
      call: BlockId
      tool: ToolName
      input: JsonValue
      /** The provider's continuation state for the pass that emitted this
       * call, riding back so the adapter can hand it to the provider with
       * the reconstructed batch. Opaque above the adapter, runtime-only:
       * Machine carries it between the passes of one turn and no block
       * ever holds it. Absent is lawful — a restart forgets it and the
       * model re-derives, which is exactly the pre-carry world. */
      carry?: JsonValue
    }>
  | Readonly<{
      role: "tool_result"
      call: BlockId
      tool: ToolName
      rendered: JsonValue
      /** Materialized bytes of the direct blob target of the `sys_read` this
       * pass is continuing (§7); historical results stay descriptors. */
      media?: readonly LlmPart[]
    }>

export type LlmToolDeclaration = Readonly<{
  name: ToolName
  description: string
  input: JsonValue
}>

/** One fully assembled print job (§2): deterministic for a StepView. */
export type LlmContext = Readonly<{
  system: readonly string[]
  messages: readonly LlmMessage[]
  tools: readonly LlmToolDeclaration[]
}>

/**
 * Ordered provider-neutral output events. The adapter normalizes provider
 * fragments: text streams as deltas for transient observation, while each
 * tool call and media item arrives complete.
 */
export type LlmEvent =
  | Readonly<{ kind: "text"; delta: string }>
  | Readonly<{ kind: "tool_call"; tool: string; input: JsonValue }>
  | Readonly<{ kind: "media"; mediaType: string; bytes: Bytes }>
  /** The pass is composing a tool call's ARGUMENTS: bytes are arriving
   * that will never be text and never be words on a screen. Without this
   * a model writing a file into a call looks exactly like a hung
   * connection — the one channel a surface could see stays silent for as
   * long as the file takes. */
  | Readonly<{ kind: "drafting"; characters: number }>
  /** The model's own reasoning channel. Transient by nature and NEVER
   * durable: no block carries it. It exists so a pass that thinks for
   * minutes before writing a word can say so — a surface that cannot tell
   * thinking from hanging shows the same spinner for both. */
  | Readonly<{ kind: "reasoning"; delta: string }>
  /** The provider's continuation state for THIS pass, yielded once when
   * the stream ends and only when the pass emitted calls. Interleaved
   * models put their plan on the reasoning channel and the wire contract
   * says: hand it back with the batch, unmodified, or the continuation
   * starts lobotomized — a live tape paid 26k re-derived reasoning tokens
   * and a self-contradicting turn for its absence. Opaque above the
   * adapter, and NEVER durable: Machine carries it between the passes of
   * one turn in runtime memory only. */
  | Readonly<{ kind: "carry"; value: JsonValue }>

export interface Llm {
  generate(config: LlmConfig, context: LlmContext, signal: AbortSignal): AsyncIterable<LlmEvent>
}
