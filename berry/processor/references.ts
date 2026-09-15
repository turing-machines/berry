import { Address } from "../memory/address.ts"
import type { Json } from "../utils/json.ts"
import { REFERENCE_PREFIX, SHORT_HEX, SPOKEN_REFERENCE } from "../utils/reference-text.ts"

/** The window speaks short: a visible Block is spelled to the model by the first SHORT_HEX digits of its address
 * when that prefix is unique among the window's visible addresses, and the model may name it by any prefix of at
 * least SHORT_HEX digits that is unique among them; the record keeps the whole address. A handle is resolved by the
 * window, never transcribed digit by digit. */
export const reference = (address: Address): string => `${REFERENCE_PREFIX}${address}`

/** Every reference the model spelled, short or whole, standalone in prose. A standalone malformed operand must
 * reach validation, including its repair hint. */
export const spokenReferences = (text: string): readonly string[] => {
  const tokens = [...text.matchAll(SPOKEN_REFERENCE)].map(([token]) => token)
  return tokens.length === 0 && /^sha256:\S*$/.test(text) ? [text] : tokens
}

/** The one visible address a spoken reference names: the whole address when it is visible, else the one visible
 * address the spelling is a prefix of; none when it names nothing or more than one. */
export const resolveReference = (visible: readonly string[], token: string): Address | undefined => {
  if (!token.startsWith(REFERENCE_PREFIX)) return undefined
  const hex = token.slice(REFERENCE_PREFIX.length)
  if (!/^[0-9a-f]+$/.test(hex) || hex.length < SHORT_HEX || hex.length > 64) return undefined
  if (hex.length === 64) return visible.includes(hex) ? Address.parse(hex) : undefined
  const named = visible.filter((candidate) => candidate.startsWith(hex))
  return named.length === 1 ? Address.parse(named[0]!) : undefined
}

/** The text with every spoken reference the window resolves spelled whole: what the record keeps. */
export const canonicalized = (visible: readonly string[], text: string): string =>
  text.replace(SPOKEN_REFERENCE, (token) => { const address = resolveReference(visible, token); return address === undefined ? token : reference(address) })

export const parseReference = (value: Json | undefined, name: string): Address => {
  if (typeof value !== "string" || !value.startsWith(REFERENCE_PREFIX)) throw new Error(`${name} is not a ${REFERENCE_PREFIX} reference`)
  try { return Address.parse(value.slice(REFERENCE_PREFIX.length)) } catch { throw new Error(`${name} is not a valid ${REFERENCE_PREFIX} reference`) }
}

/** Reserved reference tokens have the same meaning in values and final speech. */
export const textReferences = (text: string): readonly string[] => {
  if (!text.includes("sha256:")) return []
  const tokens = [...text.matchAll(/(?<![A-Za-z0-9_])sha256:[0-9a-f]{64}(?![A-Za-z0-9_])/g)].map(([token]) => token)
  // A standalone malformed operand must reach validation, including its repair hint.
  // Abbreviations inside prose remain text and never grant addressability.
  return tokens.length === 0 && /^sha256:\S*$/.test(text) ? [text] : tokens
}
