import type { Hash } from "../tape/hash.ts"
import type { Content } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { resolveAddressNotation } from "./resolve.ts"

/**
 * BRACKETED ADDRESS REFERENCES (§8): a resolved textual address denotes the
 * same graph relation as a typed block part. Materialization preserves the
 * text and appends each resolved target once, so the canonical parent
 * derivation includes the target. Unknown and ambiguous prefixes remain text
 * and do not create graph edges.
 */
export const BRACKETED_ADDRESS_REFERENCE = /\[((?:sha256:)?[0-9a-fA-F]{8,64})\]/g

export const materializeAddressReferences = (content: Content, read: BlockReader, scan: () => Iterable<Hash>): Content => {
  const references = new Set<string>()
  for (const part of content) if (part.kind === "block") references.add(part.block as string)
  for (const part of content) {
    if (part.kind !== "text") continue
    for (const match of part.text.matchAll(BRACKETED_ADDRESS_REFERENCE)) {
      const notation = match[1]
      if (notation === undefined) continue
      const target = resolveAddressNotation(notation, scan)
      if (target !== undefined && read(target) !== undefined) references.add(target as string)
    }
  }
  const existing = new Set(content.flatMap((part) => (part.kind === "block" ? [part.block as string] : [])))
  const appended = [...references].flatMap((address) => (existing.has(address) ? [] : [{ kind: "block" as const, block: address as Hash }]))
  return appended.length === 0 ? content : [...content, ...appended]
}
