import { Address } from "../memory/address.ts"
import type { Json } from "../utils/json.ts"

export const REFERENCE_PREFIX = "sha256:"
/** The window speaks short: a visible Block is spelled to the model by the first SHORT_HEX digits of its address
 * when that prefix is unique among the window's visible addresses, and the model may name it by any prefix of at
 * least SHORT_HEX digits that is unique among them; the record keeps the whole address. A handle is resolved by the
 * window, never transcribed digit by digit. */
export const SHORT_HEX = 12
export const REFERENCE_PATTERN = `^${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}$`
export const reference = (address: Address): string => `${REFERENCE_PREFIX}${address}`
/** A token stands alone: not glued to a word character, where a JSON escape's letter (the n of \n) is not a word. */
const APART = String.raw`(?<!(?<!\\)[A-Za-z0-9_])`
const SPOKEN = new RegExp(`${APART}${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}(?![A-Za-z0-9_])`, "g")
const WHOLE = new RegExp(`${APART}sha256:([0-9a-f]{64})(?![A-Za-z0-9_])`, "g")

/** Every reference the model spelled, short or whole, standalone in prose. A standalone malformed operand must
 * reach validation, including its repair hint. */
export const spokenReferences = (text: string): readonly string[] => {
  const tokens = [...text.matchAll(SPOKEN)].map(([token]) => token)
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
  text.replace(SPOKEN, (token) => { const address = resolveReference(visible, token); return address === undefined ? token : reference(address) })

/** The short spelling of each visible address, where its first SHORT_HEX digits name it alone among the visible. */
export const shortSpellings = (visible: readonly string[]): ReadonlyMap<string, string> => {
  const counts = new Map<string, number>()
  for (const address of visible) { const head = address.slice(0, SHORT_HEX); counts.set(head, (counts.get(head) ?? 0) + 1) }
  return new Map(visible.filter((address) => counts.get(address.slice(0, SHORT_HEX)) === 1).map((address) => [address, `${REFERENCE_PREFIX}${address.slice(0, SHORT_HEX)}`]))
}

/** The text as the window speaks it: every whole visible reference with a unique short spelling shortened. */
export const shortened = (spellings: ReadonlyMap<string, string>, text: string): string =>
  spellings.size === 0 ? text : text.replace(WHOLE, (token, hex: string) => spellings.get(hex) ?? token)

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
