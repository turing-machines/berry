import type { Hash } from "./hash.ts"
import { isCanonicalAddress, isJsonRecord } from "./hash.ts"
import type { Body, Content, Draft } from "./block.ts"
import { draftOf } from "./block.ts"
import type { BlockReader } from "./closure.ts"

/**
 * THE TREE — the one convention of a block with NAMED children (git's
 * tree object): a data record whose json part carries the ENTRIES `{ tree:
 * { name: address } }`, every
 * address ALSO written as a typed block part, so the referential closure
 * law alone carries the subtree (the children are parents, M3 holds them
 * to stand). By the foundation this is a chosen payload grammar — any
 * Merkle functor (Lochbihler–Marić Thm 5) — never an instruction: the
 * window shows a tree as its shallow projection (the names beside the
 * children's handles), and the model reads under it by `load { handle,
 * path }` through `walk`, the one path reader. A directory, the catalog,
 * the model's own library, a bundle of results — every producer of
 * "named children" spells this one form, and sorted names over
 * content-named leaves make it canonical: two producers of the same tree
 * build the same root, and hash-consing shares every subtree they share.
 * A leaf is any record (a text, a payload's descriptor, a tree). The node
 * ≤ W law reads: a tree too wide for the window is a tree of trees,
 * never a wider one.
 *
 * THE FORM LIVES WITH THE TAPE'S VOCABULARY — beside the bytes descriptor
 * (the other payload grammar): a grammar over records that every organ
 * reads — the processor (load by path), the world (the disk's fold, the
 * import door, checkout, the `tree` word), a monitor to come — and that
 * a second implementation must read, so it belongs to the frozen
 * vocabulary, not to any organ.
 */
export const TREE = "tree"

/** A child's name: one path segment — never empty, never a dot-walk, never a separator. */
export const isPlainSegment = (name: string): boolean => name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\")

/** The one composer of a tree record. */
export const treeOf = (entries: Readonly<{ [name: string]: Hash }>): Draft => {
  const names = Object.keys(entries).sort()
  for (const name of names) if (!isPlainSegment(name)) throw new Error(`tree: ${JSON.stringify(name)} is not a plain segment — a tree names its children by single segments`)
  const content: Content = [
    { kind: "json", value: { [TREE]: Object.fromEntries(names.map((name) => [name, entries[name] as string])) } },
    ...names.map((name) => ({ kind: "block" as const, block: entries[name] as Hash })),
  ]
  return draftOf({ kind: "data", content }, "world")
}

/** The one reader of a tree record: its entries, or nothing — a json
 * `tree` whose every name is plain and every address rides as a typed
 * block part; anything else is not a tree. */
export const entriesOf = (body: Body): Readonly<{ [name: string]: Hash }> | undefined => {
  if (body.kind !== "data") return undefined
  const typed = new Set<string>(body.content.flatMap((part) => (part.kind === "block" ? [part.block as string] : [])))
  for (const part of body.content) {
    if (part.kind !== "json" || !isJsonRecord(part.value)) continue
    const tree = part.value[TREE]
    if (!isJsonRecord(tree)) continue
    const entries: { [name: string]: Hash } = {}
    for (const [name, target] of Object.entries(tree)) {
      if (!isPlainSegment(name) || !isCanonicalAddress(target) || !typed.has(target)) return undefined
      entries[name] = target
    }
    return entries
  }
  return undefined
}

/** THE WALK: a slash-separated path of names under a root, one tree per
 * segment; a name no tree's entries hold — or a record that is no tree
 * — answers nothing. */
export const walk = (read: BlockReader, root: Hash, path: string): Hash | undefined => {
  let at: Hash | undefined = root
  for (const name of path.split("/").filter((held) => held !== "")) {
    const block = read(at)
    at = block === undefined ? undefined : entriesOf(block.body)?.[name]
    if (at === undefined) return undefined
  }
  return at
}

