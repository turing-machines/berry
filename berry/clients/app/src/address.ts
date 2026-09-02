import type { WirePart } from "../../../server/wire.ts"
/**
 * THE ADDRESS IN THE GLASS — one spelling, one reader (SSOT). The
 * machine's handle notation `#<12 hex>` is how every pane writes a
 * record's name (the very token the window writes), and the notations a
 * text can carry are read here alone: the handle `#…`, the bracketed
 * short address `[…]` of the earlier vocabulary, a full `sha256:…`, and
 * the markdown link a model writes over any of them — `[label](#…)`. A
 * notation only POINTS; the promise of a target is a direct typed edge of
 * the same record (the designation law) — resolve against those, and a
 * notation that no edge answers stays prose.
 */
export const spell = (address: string): string => `#${address.replace(/^sha256:/, "").slice(0, 12)}`

/** A quote's caption: the source's word, and how much of the slice the
 * wire left behind when its bound cut the text. */
export const quoteCaption = (part: Extract<WirePart, { kind: "quote" }>): string =>
  part.length > part.text.length ? `${spell(part.block)} · +${part.length - part.text.length} chars` : spell(part.block)

/** The page's translation table read backwards, or the short hash — the
 * one label every pane draws an address under (wire.ts `names`). */
export const labelOf = (names: Readonly<{ [address: string]: string }> | undefined, address: string): string => names?.[address] ?? spell(address)

export type AddressNotation = Readonly<{
  /** where the notation stands in the text, and how long it is */
  index: number
  length: number
  /** the hex the notation wrote, lowercased, without `sha256:` */
  digest: string
  /** a markdown link's label, when it is words and not the address itself */
  label?: string
}>

// the markdown link's URL is read charitably: any path a model invents around the hex — `(#hex)`, `(../r/hex)`,
// `(records/hex)` — is the same pointer (a live model dressed every address as [`#hex`](../r/hex)); the promise of a
// target still comes only from a typed edge, so a foreign URL that happens to end in hex stays prose
const NOTATION = /\[([^\]\n]*)\]\(([^()\s]*?)#?((?:sha256:)?[0-9a-fA-F]{8,64})\)|\[#?((?:sha256:)?[0-9a-fA-F]{8,64})\]|#([0-9a-f]{12}(?:[0-9a-f]{52})?)\b|(sha256:[0-9a-f]{64})/g
const IS_NOTATION = /^#?(?:sha256:)?[0-9a-fA-F]{8,64}$/

/** Every address notation a text carries, in order. */
export function* notationsOf(text: string): Iterable<AddressNotation> {
  for (const match of text.matchAll(NOTATION)) {
    const raw = (match[3] ?? match[4] ?? match[5] ?? match[6]) as string
    const digest = raw.replace(/^sha256:/i, "").toLowerCase()
    const written = match[1]?.trim().replace(/^`+|`+$/g, "").trim() // a backticked label is the label (models quote addresses as code)
    const label = written === undefined || written === "" || IS_NOTATION.test(written) ? undefined : written
    yield { index: match.index, length: match[0].length, digest, ...(label === undefined ? {} : { label }) }
  }
}

/** The target a notation points at among a record's typed edges: the one
 * address the digest prefixes; none or several — no target. */
export const targetOf = (digest: string, targets: readonly string[]): string | undefined => {
  const matches = targets.filter((address) => address.replace(/^sha256:/, "").toLowerCase().startsWith(digest))
  return matches.length === 1 ? matches[0] : undefined
}

/** The one cut of a text around its resolved notations: words, and links
 * over the notations a typed edge answers — the shape every pane renders. */
export type AddressPiece = Readonly<{ kind: "text"; text: string }> | Readonly<{ kind: "address"; address: string; notation: string; label?: string }>

export const piecesOf = (text: string, targets: readonly string[]): readonly AddressPiece[] => {
  const out: AddressPiece[] = []
  let at = 0
  for (const notation of notationsOf(text)) {
    const address = targetOf(notation.digest, targets)
    if (address === undefined) continue
    const before = text.slice(at, notation.index)
    if (before !== "") out.push({ kind: "text", text: before })
    out.push({ kind: "address", address, notation: notation.digest, ...(notation.label === undefined ? {} : { label: notation.label }) })
    at = notation.index + notation.length
  }
  const tail = text.slice(at)
  if (tail !== "") out.push({ kind: "text", text: tail })
  return out
}
