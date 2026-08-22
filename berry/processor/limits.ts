/**
 * The constants of the window (P§4.5): W, the context window, in characters
 * of the rendered context — the adapter's tokenizer is the only true
 * measure; W is set below it. The other bounds of the calculation have
 * their own carriers: the output bound W′ is the catalog's max_output (the
 * model's own), the payload and leaf bounds are the tape's (LEAF_BYTES);
 * a record larger than W is read as a zipper (collapsed), never refused
 * by the tape (D2).
 */
export type Limits = Readonly<{ contextWindow: number }>

export const LIMITS: Limits = { contextWindow: 160_000 }
