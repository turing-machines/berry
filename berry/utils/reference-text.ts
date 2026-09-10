export const SHORT_HEX = 12
export const REFERENCE_PREFIX = "sha256:"
export const REFERENCE_PATTERN = `^${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}$`
/** A token stands alone, including after a JSON newline escape. */
const APART = String.raw`(?<!(?<!\\)[A-Za-z0-9_])`
export const SPOKEN_REFERENCE = new RegExp(`${APART}${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}(?![A-Za-z0-9_])`, "g")
const WHOLE = new RegExp(`${APART}sha256:([0-9a-f]{64})(?![A-Za-z0-9_])`, "g")

/** Shorten only prefixes unique in this window; collisions retain full addresses. */
export const shortSpellings = (visible: readonly string[]): ReadonlyMap<string, string> => {
  const counts = new Map<string, number>()
  for (const address of visible) { const head = address.slice(0, SHORT_HEX); counts.set(head, (counts.get(head) ?? 0) + 1) }
  return new Map(visible.filter(address => counts.get(address.slice(0, SHORT_HEX)) === 1).map(address => [address, `${REFERENCE_PREFIX}${address.slice(0, SHORT_HEX)}`]))
}

export const shortened = (spellings: ReadonlyMap<string, string>, text: string): string =>
  spellings.size === 0 ? text : text.replace(WHOLE, (token, hex: string) => spellings.get(hex) ?? token)
