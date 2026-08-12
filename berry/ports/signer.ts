import type { BlockId } from "../core/codec.ts"
import type { SignatureValue } from "../core/sign.ts"

/**
 * The signing port (§15 sys_sign): composition supplies named signing
 * capabilities; the machine's duties stop at the seam — resolve the
 * name, sign the pin, verify before commit. Key material is a
 * composition secret behind the closure — used, never seen (§19.3):
 * no result, fault or log carries anything beyond the public part.
 * A key carries its discipline at composition; there is no per-call
 * algorithm switch. A composition without signers is a lawful machine
 * that cannot sign — and receiving needs no key at all: verification
 * is the public half.
 */
export type Signer = Readonly<{
  /** The public part, lowercase hex — stated in every signature value. */
  key: string
  sign(over: BlockId): SignatureValue
}>

export type Signers = Readonly<{ [name: string]: Signer }>

/** The machine's own key — the default when a call names no signer. */
export const IDENTITY_SIGNER = "identity"
