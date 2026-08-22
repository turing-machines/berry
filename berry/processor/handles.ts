import type { Hash } from "../tape/hash.ts"
import { digestOf } from "../tape/hash.ts"
import type { Block } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"

/**
 * THE BOUNDARY OF THE WINDOW (P§4.5): the executor cannot copy λ-bit names
 * reliably (Jelassi 2024, Peng 2024), so it designates blocks by HANDLES —
 * short opaque tokens of a relocation table the harness keeps for the
 * window (D6: handle table). THE LAW OF THE VISIBLE SET: the only names the
 * executor may designate are those rendered in its window, those delivered
 * to it, and the registers' own (Miller Lemma 3); any other token is
 * Garbage symbolically and a preimage guess computationally — a handle
 * outside the table is refused (invisible_reference), never resolved.
 * COLLAPSE is the shallow projection (Miller Lemma 2; Lochbihler–Marić
 * Thm 5): a block stands in the window as its handle line when it does not
 * fit or is out of the base..head range; LOAD expands a visible handle into
 * the next window, through the tape's verifying read.
 */
export type Handle = string

/** The handle of a name: '#' and the first twelve hex digits — opaque to
 * the executor (it is not told it is a prefix), copyable, and unique in
 * any visible set of realistic size; a clash inside one visible set falls
 * back to the full digest. */
export const handleOf = (hash: Hash): Handle => `#${digestOf(hash).slice(0, 12)}`

export const isHandle = (text: unknown): text is Handle => typeof text === "string" && /^#[0-9a-f]{12}(?:[0-9a-f]{52})?$/.test(text)

/** The relocation table: handle ↦ name, over the visible set. */
export type Handles = ReadonlyMap<Handle, Hash>

export const handlesOf = (names: Iterable<Hash>): Handles => {
  const table = new Map<Handle, Hash>()
  for (const name of names) {
    const short = handleOf(name)
    const standing = table.get(short)
    if (standing === undefined) table.set(short, name)
    else if (standing !== name) table.set(`#${digestOf(name)}`, name) // a prefix clash: the full digest
  }
  return table
}

/** The one-line stand-in of a block in the window — its handle (as the
 * table spells it), its kind, and its size; the executor may load it by
 * the handle. */
export const collapse = (block: Block, handle: Handle = handleOf(block.id)): string => {
  const content = contentOfBody(block.body)
  const size = content.reduce((n, part) => n + (part.kind === "text" ? part.text.length : part.kind === "json" ? JSON.stringify(part.value).length : 0), 0)
  return `[${handle} ${block.body.kind}${block.body.kind === "bytes" ? ` ${block.body.mediaType} ${block.body.size}b` : size > 0 ? ` ${size}ch` : ""}]`
}
