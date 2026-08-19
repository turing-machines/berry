import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import type { Block, Content, Draft } from "../tape/block.ts"
import { draftOf, idOf, manifestOf, textOfBody } from "../tape/block.ts"

/**
 * Trees over the tape — the one manifest convention. A tree is a standing
 * data record: a json part `{ tree: { name: address } }` naming the
 * children, each address also spelled as a typed block part so the
 * exposure law alone carries the subtree into the closure. A leaf is a
 * data record whose content is the file's text. Nothing new in the ISA:
 * the model walks a tree with `load`, a grant hands a whole routine by its
 * root.
 *
 * Landing is idempotent by construction: identical records collapse, so
 * re-landing a tree costs exactly its changed path to the root.
 */

/** Directories that are machinery, never content. */
const NEVER_CONTENT = new Set([".git", "node_modules"])

/** The manifest's segment law, spelled once: a tree names children by
 * single path segments — anything else is a record trying to walk out of
 * its directory. The composer refuses to write one; the reader refuses
 * to follow one. */
const plainSegment = (name: string): boolean =>
  name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\")

const leafDraft = (text: string): Draft => draftOf({ kind: "data", content: [{ kind: "text", text }] }, "world")

const treeDraft = (entries: Readonly<{ [name: string]: Hash }>): Draft => {
  const names = Object.keys(entries).sort()
  const content: Content = [
    { kind: "json", value: { tree: Object.fromEntries(names.map((name) => [name, entries[name] as string])) } },
    ...names.map((name) => ({ kind: "block" as const, block: entries[name] as Hash })),
  ]
  return draftOf({ kind: "data", content }, "world")
}

/**
 * Compose a directory into a closure bundle: drafts in landing order
 * (leaves before roots) with pre-minted cross-references — an address is a
 * function of content alone, so the tree can be spelled before it lands.
 */
export const treeDrafts = (dir: string): Readonly<{ root: Hash; drafts: readonly Draft[] }> => {
  const drafts: Draft[] = []
  const seen = new Set<string>()
  const push = (draft: Draft): Hash => {
    const id = idOf(draft)
    if (!seen.has(id as string)) {
      seen.add(id as string)
      drafts.push(draft)
    }
    return id
  }
  const walk = (at: string): Hash => {
    const entries: { [name: string]: Hash } = {}
    for (const name of readdirSync(at).sort()) {
      if (NEVER_CONTENT.has(name)) continue
      const path = join(at, name)
      if (statSync(path).isDirectory()) {
        entries[name] = walk(path)
      } else {
        const bytes = readFileSync(path)
        const text = bytes.toString("utf8")
        if (!Buffer.from(text, "utf8").equals(bytes)) {
          throw new Error(`tree: ${path} is not UTF-8 text — binary payloads ride the byte plane, not tree leaves`)
        }
        entries[name] = push(leafDraft(text))
      }
    }
    return push(treeDraft(entries))
  }
  const root = walk(dir)
  return { root, drafts }
}

/**
 * Compose a one-level tree from names to leaf texts — the same manifest
 * convention with no filesystem underneath: the catalog and other
 * in-memory partitions land through here.
 */
export const treeOf = (leaves: Readonly<{ [name: string]: string }>): Readonly<{ root: Hash; drafts: readonly Draft[] }> => {
  const entries: { [name: string]: Hash } = {}
  const drafts: Draft[] = []
  for (const name of Object.keys(leaves).sort()) {
    if (!plainSegment(name)) throw new Error(`tree: ${JSON.stringify(name)} is not a plain segment — a manifest names children by single segments`)
    const draft = leafDraft(leaves[name] as string)
    entries[name] = idOf(draft)
    drafts.push(draft)
  }
  const root = treeDraft(entries)
  return { root: idOf(root), drafts: [...drafts, root] }
}

type TreeReader = (hash: Hash) => Block | undefined

/** Read a tree whole: root address → { path: text }. A root that is not a
 * tree record teaches instead of guessing. */
export const readTree = (read: TreeReader, root: Hash): Readonly<{ [path: string]: string }> => {
  const rootBlock = read(root)
  if (rootBlock === undefined) throw new Error(`tree: unknown root ${root}`)
  if (manifestOf(rootBlock.body) === undefined) {
    throw new Error(`tree: ${root} is not a tree record — a tree carries a json part { tree: { name: address } }`)
  }
  const out: { [path: string]: string } = {}
  const walk = (at: Hash, prefix: string): void => {
    const block = read(at)
    if (block === undefined) throw new Error(`tree: missing record ${at} — the closure did not land whole`)
    const manifest = manifestOf(block.body)
    if (manifest === undefined) {
      out[prefix] = block.body.kind === "data" ? textOfBody(block.body) : ""
      return
    }
    for (const [name, address] of Object.entries(manifest)) {
      if (!plainSegment(name)) {
        throw new Error(`tree: manifest name ${JSON.stringify(name)} is not a plain segment`)
      }
      walk(address as Hash, prefix === "" ? name : `${prefix}/${name}`)
    }
  }
  walk(root, "")
  return out
}
