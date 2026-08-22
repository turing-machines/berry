import type { Hash } from "../tape/hash.ts"

/**
 * NEW (P§4.10): a fresh name. A content-addressed store has no gensym —
 * two computations from one snapshot with one deterministic executor
 * produce one node (hash-consing, a theorem of the medium) — and no
 * equivariant function of the data yields a fresh atom (Pitts 2003 Prop 8):
 * the executor cannot supply freshness, so freshness is the mechanism's
 * primitive, and its SOURCE is a decision (D11): a nonce of ≥ 128 bits from
 * the world's randomness, or a position in a serialized chain. The
 * processor never derives it from content. A closed call needs none: its
 * child is tagged by the call record, which is already unique per position
 * in the caller's chain.
 */
export type NonceSource = () => Hash
