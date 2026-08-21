import type { Hash } from "../tape/hash.ts"
import { parseAddress } from "../tape/hash.ts"
import { manifestOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"
import { isControlRegister } from "./registers.ts"

/**
 * Address translation (§2.1/§5) — the addressing law, stated once for
 * every reader of a name: a written address pins; a name resolves in the
 * register file; a path (`disk/system.md`) resolves its first segment
 * there and walks tree manifests — late at the root, pinned below. The
 * exact bound word always wins over a walk. Termination is by
 * construction: manifest values address earlier records, so a walk can
 * only descend into the past. A derivation over the registers and the
 * tape — it writes nothing; the instructions, the world's tools and the
 * monitor's services all resolve through here.
 */

/** One namespace, read side: the control registers answer resolution beside
 * the bindings — memory-mapped, PDP-11 style, no special tool call. `tools`
 * is the PSW mask, not an address — it never resolves. */
const registerOf = (registers: Registers, name: string): Hash | undefined =>
  isControlRegister(name) ? registers[name] : registers.bindings.get(name)

/** The translation table read backwards — the operator's addr2line: the
 * name of every address a binding or a walked manifest names, for the
 * gauges that draw addresses (the state panel, the process table). A
 * derivation for the eye alone — the machine never resolves backwards,
 * and the forward law below stands untouched. The first name found wins,
 * a binding before its walk — the mirror of "the exact bound word always
 * wins over a walk" — and a claimed address ends the descent (its
 * subtree already carries the first road's names); termination is the
 * forward walk's own: manifest values address earlier records. */
export const namesOf = (read: BlockReader, registers: Registers): ReadonlyMap<Hash, string> => {
  const out = new Map<Hash, string>()
  const walk = (address: Hash, path: string): void => {
    if (out.has(address)) return
    out.set(address, path)
    const block = read(address)
    const manifest = block === undefined ? undefined : manifestOf(block.body)
    if (manifest === undefined) return
    for (const [name, child] of Object.entries(manifest)) walk(child as Hash, `${path}/${name}`)
  }
  for (const [name, address] of registers.bindings) walk(address, name)
  return out
}

/** The short address canon (git's road, docker's floor): a model-written
 * address may abbreviate to a prefix of the digest — with or without the
 * sha256: notation — and the reader restores it the way wrong hex case
 * restores (§3): the tape always carries the full address, the tolerance
 * lives at this one reader. Eight hex is the floor; the window's address
 * column writes twelve. Expansion walks the tape's order (the optional
 * `scan`), and a prefix two records share resolves to NOTHING — ambiguity
 * is never a guess; the caller's diagnostic states the fix. An exact
 * bound name still wins over an abbreviation: the exact word is the law. */
export const SHORT_FLOOR = 8

const prefixOf = (value: string): string | undefined => {
  const met = /^(?:sha256:)?([0-9a-fA-F]+)$/.exec(value)
  const digest = met?.[1]
  return digest !== undefined && digest.length >= SHORT_FLOOR && digest.length < 64 ? digest.toLowerCase() : undefined
}

const expandPrefix = (value: string, scan: () => Iterable<Hash>): Hash | undefined => {
  const prefix = prefixOf(value)
  if (prefix === undefined) return undefined
  let found: Hash | undefined
  for (const held of scan()) {
    if (!(held as string).slice(7).startsWith(prefix)) continue
    if (found !== undefined && found !== held) return undefined
    found = held
  }
  return found
}

/** Address notation without the register namespace. An inline address
 * reference cannot be captured by a binding that happens to resemble one.
 * Full notation restores case; a short one expands only while unique. */
export const resolveAddressNotation = (value: string, scan: () => Iterable<Hash>): Hash | undefined =>
  parseAddress(value) ?? expandPrefix(value, scan)

/** True when a value reads as an abbreviated address — the diagnostics ask. */
export const looksAbbreviated = (value: string): boolean => prefixOf(value) !== undefined

/** The write side of the notation this reader restores: the window's
 * address column and the bracketed reference token hand a model twelve
 * hex of the digest. One statement for every author that hands an
 * address to a model — the compile's column, put's confirmation, the
 * monitor's handoffs. */
export const columnOf = (hash: Hash): string => (hash as string).slice(7, 7 + 12)
export const referenceOf = (hash: Hash): string => `[${columnOf(hash)}]`

export const resolve = (read: BlockReader, registers: Registers, value: string, scan?: () => Iterable<Hash>): Hash | undefined => {
  const pinned = parseAddress(value)
  if (pinned !== undefined) return pinned
  const exact = registerOf(registers, value)
  if (exact !== undefined) return exact
  if (scan !== undefined) {
    const expanded = expandPrefix(value, scan)
    if (expanded !== undefined) return expanded
  }
  if (!value.includes("/")) return undefined
  const [root, ...restRaw] = value.split("/")
  const rest = restRaw.filter((held) => held !== "")
  if (root === undefined || rest.length === 0) return undefined
  let cursor = registerOf(registers, root)
  for (const segment of rest) {
    if (cursor === undefined) return undefined
    const block = read(cursor)
    if (block === undefined) return undefined
    cursor = manifestOf(block.body)?.[segment] as Hash | undefined
  }
  return cursor
}
