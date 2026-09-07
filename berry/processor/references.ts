import { Address } from "../memory/address.ts"
import type { Json } from "../utils/json.ts"

export const REFERENCE_PREFIX = "sha256:"
export const REFERENCE_PATTERN = `^${REFERENCE_PREFIX}[0-9a-f]{64}$`
export const reference = (address: Address): string => `${REFERENCE_PREFIX}${address}`

export const parseReference = (value: Json | undefined, name: string): Address => {
  if (typeof value !== "string" || !value.startsWith(REFERENCE_PREFIX)) throw new Error(`${name} is not a ${REFERENCE_PREFIX} reference`)
  try { return Address.parse(value.slice(REFERENCE_PREFIX.length)) } catch { throw new Error(`${name} is not a valid ${REFERENCE_PREFIX} reference`) }
}

/** Reserved reference tokens have the same meaning in values and final speech. */
export const textReferences = (text: string): readonly string[] => {
  const tokens = [...text.matchAll(/(?<![A-Za-z0-9_])sha256:[0-9a-f]{64}(?![A-Za-z0-9_])/g)].map(([token]) => token)
  // A standalone malformed operand must reach validation, including its repair hint.
  // Abbreviations inside prose remain text and never grant addressability.
  return tokens.length === 0 && /^sha256:\S*$/.test(text) ? [text] : tokens
}
