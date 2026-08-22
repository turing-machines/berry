/**
 * The constants of the executor and the harness (P§4.5): W the context
 * window, W′ the output bound, B the word register, P the payload bound,
 * K the parent bound. Sizes here are characters of the rendered context —
 * the adapter's tokenizer is the only true measure; W is set below it.
 * K·λ/b + max|s₀| ≤ W is the arithmetic that makes one shallow projection
 * fit: a record larger than W is read as a zipper (collapsed), never
 * refused by the tape (D2).
 */
export type Limits = Readonly<{
  contextWindow: number
  maxTokens: number
  wordBytes: number
  maxPayload: number
  maxParents: number
}>

export const LIMITS: Limits = {
  contextWindow: 160_000,
  maxTokens: 8192,
  wordBytes: 4096,
  maxPayload: 1_000_000,
  maxParents: 1024,
}
