/**
 * Cross-dialect wire helpers — the derivations every chat dialect
 * performs identically, stated ONCE. A fact each dialect respelled
 * for itself drifted one adapter at a time (three spellings of the
 * token estimate, two of the call id).
 */

/** §10.16: the machine's call identity on a provider wire — the digest
 * hex without its `sha256:` prefix, so BOTH correlation sides derive
 * one id from the block identity and length-capped vendors still fit. */
export const wireCallId = (id: string): string => (id.startsWith("sha256:") ? id.slice("sha256:".length) : id)

/** The ONE stream-side token estimate (ports/model.ts: progress speaks
 * tokens, the model's own unit): chars/4, the prose floor — the
 * provider's stated usage supersedes it the moment the stream ends. */
export const approxTokens = (chars: number): number => Math.ceil(chars / 4)
