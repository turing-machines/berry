import type { Hash } from "../tape/hash.ts"
import { digestOf } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"

/**
 * THE BOUNDARY OF THE WINDOW (P§4.5): the executor cannot copy λ-bit names
 * reliably (Jelassi 2024, Peng 2024), so it designates blocks by ADDRESSES
 * as the window writes them — `#` and twelve hex of the record's hash, the
 * short form of the name (git's abbreviated hash) — through a relocation
 * table the harness keeps for the window (D6: the address table, short
 * address ↦ hash). The tape is the machine's memory and the address is the
 * one operand that reaches it: `load` reads a record by address, `set_base`
 * moves the window to one, a written address is a citation; there is no
 * other way to name a record — no name, no path. THE LAW OF THE VISIBLE
 * SET: the only addresses the executor may write are those rendered in its
 * window, those delivered to it, and the registers' own (Miller Lemma 3);
 * any other token is Garbage symbolically and a preimage guess
 * computationally — an address outside the table is refused
 * (address_not_found), never resolved. COLLAPSE is the shallow projection
 * (Miller Lemma 2; Lochbihler–Marić Thm 5): a block stands in the window as
 * its address line when it does not fit or is out of the base..head range;
 * LOAD expands a visible address into the next window, through the tape's
 * verifying read.
 */
export type Address = string

/** The characters a collapse line shows of a record's words — the head. */
export const HEAD_CHARS = 40

/** The address of a hash: '#' and the first twelve hex digits — opaque to
 * the executor (it is not told it is a prefix), copyable, and unique in
 * any visible set of realistic size; a clash inside one visible set falls
 * back to the full digest. */
export const addressOf = (hash: Hash): Address => `#${digestOf(hash).slice(0, 12)}`

/** The clash fallback: the full digest as an address. */
const fullAddressOf = (hash: Hash): Address => `#${digestOf(hash)}`

/** Whether a written address names this hash — the short spelling or the
 * full (the table writes the full form on a prefix clash, and the executor
 * copies what the window spells): the ONE matcher every resolver of a
 * recorded operand reads through (restore's child registers, compile's
 * declaration) — a second spelling of the notation does not exist. */
export const isAddressOf = (address: string, hash: Hash): boolean => address === addressOf(hash) || address === fullAddressOf(hash)

export const isAddress = (text: unknown): text is Address => typeof text === "string" && /^#[0-9a-f]{12}(?:[0-9a-f]{52})?$/.test(text)

/** Every address-shaped token a text shows, in order of writing — the one
 * reader of the notation out of prose (the window's text, the executor's). */
const ADDRESS_TOKEN = /#[0-9a-f]{12}(?:[0-9a-f]{52})?\b/g
export const addressTokensOf = (text: string): readonly Address[] => [...text.matchAll(ADDRESS_TOKEN)].map((match) => match[0])

/** Rewrite every address-shaped token through the one reader of the
 * notation. VIEW uses this to relocate typed edges and to take operand
 * syntax away from prose that names no edge: on the address bus `#…`
 * means one thing, a name in the relocation table. */
export const mapAddressTokens = (text: string, replace: (address: Address) => string): string =>
  text.replace(ADDRESS_TOKEN, (address) => replace(address))

/** The relocation table: address ↦ name, over the visible set. */
export type Addresses = ReadonlyMap<Address, Hash>

/** THE ASSIGNMENT of one name into a table under construction — the one
 * spelling of the clash law: the short address, or the full digest when
 * another name already holds the short form; asking again returns the
 * standing spelling. Every builder of a table assigns through here. */
export const assignedIn = (table: Map<Address, Hash>, hash: Hash): Address => {
  const short = addressOf(hash)
  const standing = table.get(short)
  if (standing === undefined) {
    table.set(short, hash)
    return short
  }
  if (standing === hash) return short
  const full = fullAddressOf(hash)
  table.set(full, hash)
  return full
}

export const addressesOf = (names: Iterable<Hash>): Addresses => {
  const table = new Map<Address, Hash>()
  for (const name of names) assignedIn(table, name)
  return table
}

/** The one-line stand-in of a block in the window — its address (as the
 * table spells it), its kind, its size, and the HEAD of its words: the
 * first characters of its text, so seven store pairs in a row read as
 * seven named things, not seven anonymous pointers (a live model,
 * matching bare pairs to its items by count, shifted the whole queue by
 * one). Addresses inside the head fold to "#…" — the head is prose, and
 * a raw name there would bait a copy the table may not hold. */
export const collapse = (block: Block, address: Address): string => {
  const content = contentOfBody(block.body)
  const size = content.reduce((n, part) => n + (part.kind === "text" ? part.text.length : part.kind === "json" ? JSON.stringify(part.value).length : 0), 0)
  const words = content
    .flatMap((part) => (part.kind === "text" ? [part.text] : []))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/#[0-9a-f]{12}(?:[0-9a-f]{52})?/g, "#…")
  const head = words === "" ? "" : ` “${words.length > HEAD_CHARS ? `${words.slice(0, HEAD_CHARS)}…` : words}”`
  return `[${address} ${block.body.kind}${block.body.kind === "bytes" ? ` ${block.body.mediaType} ${block.body.size}b` : size > 0 ? ` ${size}ch` : ""}${head}]`
}
