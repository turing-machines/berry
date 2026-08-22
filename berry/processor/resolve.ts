import type { Hash, Json } from "../tape/hash.ts"
import { digestOf, parseAddress } from "../tape/hash.ts"
import type { Content, Part } from "../tape/block.ts"
import { manifestOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"
import { isControlRegister } from "./registers.ts"

/**
 * ADDRESS TRANSLATION — the one road that reads a name, for every consumer
 * (§5; the linker's name resolution, S/370 DAT, git's short hash):
 *
 *   1. a written canonical address pins (wrong hex case restores — model
 *      text — and a bare 64-hex digest restores its dress);
 *   2. an exact name answers by the registers — the control registers
 *      beside the bindings, memory-mapped;
 *   3. an abbreviated address — eight hex or more, with or without the
 *      notation — restores when UNIQUE over the scan; two records sharing
 *      the prefix resolve to NOTHING (ambiguity is never a guess);
 *   4. a path `root/…` resolves its first segment and walks tree
 *      manifests — only into the past, so it terminates by construction (T1).
 *
 * There is no reverse translation in the mechanism: a register holds the
 * absolute; the relative is the reader's derivation. The writing side of
 * the same notation lives here too — the address COLUMN of the window and
 * the reference TOKEN model text writes — and their reader, ADMISSION:
 * the tokens a completion writes become its typed edges.
 */

/** The address column's width: twelve hex of the digest. */
const COLUMN = 12
/** An abbreviated address, as a whole operand: the floor is eight hex. */
const ABBREVIATED = /^(?:sha256:)?([0-9a-fA-F]{8,64})$/
/** The reference token inside prose: `[address]` or `[prefix]`. */
const REFERENCE = /\[((?:sha256:)?[0-9a-fA-F]{8,64})\]/g

/** The address column — the window is addressed memory, every message
 * wears its record's column. */
export const columnOf = (hash: Hash): string => digestOf(hash).slice(0, COLUMN)

/** The reference token — the writing side of the column's notation:
 * `[<12 hex>]`, what a result hands the model to quote by reference. */
export const referenceOf = (hash: Hash): string => `[${columnOf(hash)}]`

/** The notations a text writes inside brackets, in order of appearance —
 * the reading side of the token; each is an address or an abbreviation,
 * resolved by the address law, never by name. */
export const referencesOf = (text: string): readonly string[] => [...text.matchAll(REFERENCE)].map((match) => match[1] as string)

/** The address law's first and third rungs, no names in between: a
 * written address pins; an abbreviation restores when unique. */
const pinOf = (written: string, scan?: () => Iterable<Hash>): Hash | undefined => {
  const pinned = parseAddress(written)
  if (pinned !== undefined) return pinned
  const digest = ABBREVIATED.exec(written)?.[1]?.toLowerCase()
  if (digest === undefined || scan === undefined) return undefined
  let found: Hash | undefined
  for (const hash of scan()) {
    if (!digestOf(hash).startsWith(digest)) continue
    if (found !== undefined && found !== hash) return undefined // two share it: nothing
    found = hash
  }
  return found
}

/** One segment: address, exact name (control register or binding),
 * abbreviation — in that order; the exact bound word always wins over
 * an abbreviation, an address always wins over a name. */
const segmentOf = (registers: Registers, written: string, scan?: () => Iterable<Hash>): Hash | undefined => {
  const pinned = parseAddress(written)
  if (pinned !== undefined) return pinned
  if (isControlRegister(written)) return registers[written]
  const bound = registers.bindings.get(written)
  if (bound !== undefined) return bound
  return pinOf(written, scan)
}

/** THE ONE RESOLUTION. The value is model-written: a string or nothing;
 * surrounding whitespace is tolerance, prose stays prose. */
export const resolve = (read: BlockReader, registers: Registers, value: Json, scan?: () => Iterable<Hash>): Hash | undefined => {
  if (typeof value !== "string") return undefined
  const written = value.trim()
  if (written === "") return undefined
  const direct = segmentOf(registers, written, scan)
  if (direct !== undefined) return direct
  // a path: the first segment by the law above, the rest by manifests
  const segments = written.split("/")
  if (segments.length < 2) return undefined
  let cursor = segmentOf(registers, segments[0] as string, scan)
  for (const segment of segments.slice(1)) {
    if (cursor === undefined) return undefined
    const block = read(cursor)
    if (block === undefined) return undefined
    const manifest = manifestOf(block.body)
    if (manifest === undefined) return undefined
    cursor = manifest[segment] as Hash | undefined
  }
  return cursor
}

/** ADMISSION — the referential closure law applied to model text: every
 * reference token in the text parts resolves by the address law against
 * the tape, and each UNIQUE standing target rides as a typed block part,
 * the text unchanged; an unknown or ambiguous token stays text. Thus the
 * bracketed notation and its typed edge are one relation, and a compact
 * summary's index targets stay retained by construction. */
export const admit = (read: BlockReader, scan: () => Iterable<Hash>, content: Content): Content => {
  const standing = new Set<string>()
  for (const part of content) if (part.kind === "block") standing.add(part.block as string)
  const admitted: Part[] = []
  for (const part of content) {
    if (part.kind !== "text") continue
    for (const token of referencesOf(part.text)) {
      const target = pinOf(token, scan)
      if (target === undefined || standing.has(target as string) || read(target) === undefined) continue
      standing.add(target as string)
      admitted.push({ kind: "block", block: target })
    }
  }
  return admitted.length === 0 ? content : [...content, ...admitted]
}
