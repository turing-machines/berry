/**
 * The constants of the window (P§4.5), in characters of the rendered
 * context — the adapter's tokenizer is the only true measure; both are set
 * below it. W, `contextWindow`: the whole window. `zipper`: the most of ONE
 * block the window shows at once — a larger block is read as a zipper
 * (§4.5: focus + blinded rest), its tail naming where `load { from }`
 * continues; so no block is too large to read, by construction (D2). The
 * other bounds have their own carriers: the output bound W′ is the
 * catalog's max_output, the payload and leaf bounds are the tape's.
 */
export type Limits = Readonly<{ contextWindow: number; zipper: number }>

export const LIMITS: Limits = { contextWindow: 160_000, zipper: 20_000 }

/** The characters one token is worth at the conservative end (mixed
 * scripts, Cyrillic, code) — W in characters stays BELOW the model's
 * window in tokens, so the collapse (D5) acts before the vendor refuses. */
export const CHARS_PER_TOKEN = 2.5

/** The limits for a model whose window is known in tokens: W = the policy's
 * W, or less when the model's window is smaller; the zipper is the policy's. */
export const limitsOf = (contextTokens?: number): Limits =>
  contextTokens === undefined ? LIMITS : { ...LIMITS, contextWindow: Math.min(LIMITS.contextWindow, Math.floor(contextTokens * CHARS_PER_TOKEN)) }
