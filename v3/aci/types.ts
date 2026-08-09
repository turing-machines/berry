import type { JsonValue } from "../core/json.ts"
import type { Bytes } from "../core/codec.ts"

/**
 * ACI is the deterministic interface between machine state and the LLM
 * (§13). These are the transient value shapes it folds provider-neutral
 * events into; durable shapes are core blocks.
 */
export type DecodedPiece =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "media"; mediaType: string; bytes: Bytes }>

export type DecodedCall = Readonly<{
  tool: string
  input: JsonValue
}>

/** One pass's decoded output: optional assistant content plus tool calls in
 * emission order (§2: one assistant block, zero or more tool_call blocks). */
export type DecodedOutput = Readonly<{
  pieces: readonly DecodedPiece[]
  calls: readonly DecodedCall[]
}>
