import type { Hash } from "../tape/hash.ts"
import { isCanonicalAddress, isJsonRecord } from "../tape/hash.ts"
import type { Body, Content, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import type { Walk } from "../processor/tools.ts"

/**
 * THE MANIFEST — the one convention of a block with NAMED children: a
 * data record whose json part carries `{ tree: { name: address } }`, every
 * address ALSO written as a typed block part, so the referential closure
 * law alone carries the subtree (the children are parents, M3 holds them
 * to stand). By the foundation this is a chosen payload grammar — any
 * Merkle functor (Lochbihler–Marić Thm 5) — never an instruction: the
 * window shows a tree as its shallow projection (the names beside the
 * children's handles), and the model reads under it by `load { handle,
 * path }` through `walk`, the world's one path reader. A directory, the
 * catalog, the model's own library, a bundle of results — every producer
 * of "named children" spells this one form, and sorted names over
 * content-named leaves make it canonical: two producers of the same tree
 * build the same root, and hash-consing shares every subtree they share.
 * A leaf is any record (a text, a payload's descriptor, a tree). The node
 * ≤ W law reads: a manifest too long for the window is a tree of trees,
 * never a longer manifest.
 */
export const TREE = "tree"

/** A child's name: one path segment — never empty, never a dot-walk, never a separator. */
export const isPlainSegment = (name: string): boolean => name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\")

/** The one composer of a tree record. */
export const treeOf = (entries: Readonly<{ [name: string]: Hash }>): Draft => {
  const names = Object.keys(entries).sort()
  for (const name of names) if (!isPlainSegment(name)) throw new Error(`tree: ${JSON.stringify(name)} is not a plain segment — a manifest names children by single segments`)
  const content: Content = [
    { kind: "json", value: { [TREE]: Object.fromEntries(names.map((name) => [name, entries[name] as string])) } },
    ...names.map((name) => ({ kind: "block" as const, block: entries[name] as Hash })),
  ]
  return draftOf({ kind: "data", content }, "world")
}

/** The one reader of a tree record: its manifest, or nothing — a json
 * `tree` whose every name is plain and every address rides as a typed
 * block part; anything else is not a tree. */
export const manifestOf = (body: Body): Readonly<{ [name: string]: Hash }> | undefined => {
  if (body.kind !== "data") return undefined
  const typed = new Set<string>(body.content.flatMap((part) => (part.kind === "block" ? [part.block as string] : [])))
  for (const part of body.content) {
    if (part.kind !== "json" || !isJsonRecord(part.value)) continue
    const tree = part.value[TREE]
    if (!isJsonRecord(tree)) continue
    const manifest: { [name: string]: Hash } = {}
    for (const [name, target] of Object.entries(tree)) {
      if (!isPlainSegment(name) || !isCanonicalAddress(target) || !typed.has(target)) return undefined
      manifest[name] = target
    }
    return manifest
  }
  return undefined
}

/** THE WALK (processor/tools.ts Walk): a slash-separated path of names
 * under a root, one manifest per segment; a segment no manifest names —
 * or a record that is no tree — answers nothing. */
export const walk: Walk = (read, root, path) => {
  let at: Hash | undefined = root
  for (const name of path.split("/").filter((held) => held !== "")) {
    const block = read(at)
    at = block === undefined ? undefined : manifestOf(block.body)?.[name]
    if (at === undefined) return undefined
  }
  return at
}
