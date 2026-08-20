import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import type { Block, Content, Draft } from "../tape/block.ts"
import { draftOf, idOf, manifestOf, textOfBody } from "../tape/block.ts"
import type { Bytes } from "../tape/bytes.ts"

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

/** Directories that are machinery, never content — `.run` is the
 * computer's sandbox of materialized program copies inside the shared
 * partition. */
const NEVER_CONTENT = new Set([".git", "node_modules", ".run"])

/** The NAME is the declaration: a binary leaf's media type derives from
 * its extension — the world's own naming convention, never a content
 * sniff. Unknown extensions stay opaque bytes. Bought live: a screenshot
 * landed as octet-stream and no glass or seat could draw what its own
 * name declared. */
const DECLARED_TYPES: Readonly<{ [ext: string]: string }> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  pdf: "application/pdf",
}

const declaredType = (name: string): string => DECLARED_TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream"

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
 *
 * A binary file rides the byte plane, never a tree leaf: given a plane,
 * the payload writes there and the leaf is its `bytes` descriptor — the
 * media type is the file NAME's declaration (extension), never a content
 * sniff; without a plane a binary file refuses, teaching where the
 * payload belongs.
 */
export const treeDrafts = (dir: string, plane?: Bytes): Readonly<{ root: Hash; drafts: readonly Draft[] }> => {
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
          if (plane === undefined) {
            throw new Error(`tree: ${path} is not UTF-8 text — binary payloads ride the byte plane, not tree leaves`)
          }
          const blob = plane.write(new Uint8Array(bytes))
          entries[name] = push(draftOf({ kind: "bytes", blob, mediaType: declaredType(name), size: bytes.length }, "world"))
        } else {
          entries[name] = push(leafDraft(text))
        }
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
