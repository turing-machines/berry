import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { mintHash } from "../tape/hash.ts"
import type { Block, Content, Draft } from "../tape/block.ts"
import { SEED_HEAD, draftOf, encodeDraft } from "../tape/block.ts"

/**
 * Trees over the tape — the one manifest convention. A tree is an ordinary
 * record on the seed namespace: a json part `{ tree: { name: address } }`
 * naming the children, each address also spelled as a typed block part so
 * the exposure law alone carries the subtree into the closure. A leaf is a
 * record whose content is the file's text. Nothing new in the ISA: the
 * model walks a tree with `load`, a grant hands a whole skill by its root.
 *
 * Landing is idempotent by construction: identical records collapse, so
 * re-landing a tree costs exactly its changed path to the root.
 */

/** Directories that are machinery, never content. */
const NEVER_CONTENT = new Set([".git", "node_modules"])

const leafDraft = (text: string): Draft =>
  draftOf(SEED_HEAD, { kind: "input", content: [{ kind: "text", text }] }, "world")

const treeDraft = (entries: Readonly<{ [name: string]: Hash }>): Draft => {
  const names = Object.keys(entries).sort()
  const content: Content = [
    { kind: "json", value: { tree: Object.fromEntries(names.map((name) => [name, entries[name] as string])) } },
    ...names.map((name) => ({ kind: "block" as const, block: entries[name] as Hash })),
  ]
  return draftOf(SEED_HEAD, { kind: "input", content }, "world")
}

const idOf = (draft: Draft): Hash => mintHash(encodeDraft(draft))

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

type TreeReader = (hash: Hash) => Block | undefined

/** The manifest reader — the tree convention's one spelling: a json part
 * carrying { tree: { name: address } }, or nothing. */
export const manifestOf = (block: Block): Readonly<{ [name: string]: string }> | undefined => {
  if (block.body.kind !== "input") return undefined
  for (const part of block.body.content) {
    if (part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value)) {
      const tree = (part.value as { readonly [key: string]: unknown })["tree"]
      if (typeof tree === "object" && tree !== null && !Array.isArray(tree)) return tree as { [name: string]: string }
    }
  }
  return undefined
}

const textOf = (block: Block): string => {
  if (block.body.kind !== "input") return ""
  return block.body.content
    .filter((part): part is { kind: "text"; text: string } => part.kind === "text")
    .map((part) => part.text)
    .join("")
}

/** Read a tree whole: root address → { path: text }. A root that is not a
 * tree record teaches instead of guessing. */
export const readTree = (read: TreeReader, root: Hash): Readonly<{ [path: string]: string }> => {
  const rootBlock = read(root)
  if (rootBlock === undefined) throw new Error(`tree: unknown root ${root}`)
  if (manifestOf(rootBlock) === undefined) {
    throw new Error(`tree: ${root} is not a tree record — a tree carries a json part { tree: { name: address } }`)
  }
  const out: { [path: string]: string } = {}
  const walk = (at: Hash, prefix: string): void => {
    const block = read(at)
    if (block === undefined) throw new Error(`tree: missing record ${at} — the closure did not land whole`)
    const manifest = manifestOf(block)
    if (manifest === undefined) {
      out[prefix] = textOf(block)
      return
    }
    for (const [name, address] of Object.entries(manifest)) {
      // a manifest names children by single path segments — anything else
      // is a record trying to walk out of its directory
      if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
        throw new Error(`tree: manifest name ${JSON.stringify(name)} is not a plain segment`)
      }
      walk(address as Hash, prefix === "" ? name : `${prefix}/${name}`)
    }
  }
  walk(root, "")
  return out
}
