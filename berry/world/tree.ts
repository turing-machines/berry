import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { addressOf } from "../tape/hash.ts"
import type { Content, Draft } from "../tape/block.ts"
import { draftOf, idOf, manifestOf, plainSegment, textOfBody } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import type { BlockReader } from "../tape/closure.ts"

/**
 * Trees over the tape — the one manifest convention. A tree is a standing
 * data record: a json part `{ tree: { name: address } }` naming the
 * children, each address also written as a typed block part so the
 * referential closure law alone carries the subtree into the closure. A leaf is a
 * data record whose content is the file's text. Nothing new in the ISA:
 * the model walks a tree with `load`, a grant hands a whole routine by its
 * root.
 *
 * Committing is idempotent by construction: identical records collapse, so
 * re-committing a tree costs exactly its changed path to the root.
 */

/** Directories that are machinery, never content — `.run` is the
 * computer's sandbox of materialized program copies inside the shared
 * partition. */
const NEVER_CONTENT = new Set([".git", "node_modules", ".run"])

/** The NAME is the declaration: a payload's media type derives from its
 * extension — the world's own naming convention, never a content sniff.
 * Unknown extensions stay opaque bytes. Bought live: a screenshot committed
 * as octet-stream and no client or model could draw what its own name
 * declared. ONE law, two statements by force of the sealed endpoint: the
 * wire (server/wire.ts MEDIA_TYPES) carries the same table for the
 * client and the file endpoint and may import nothing, and this layer may
 * not reach the wire — a test pins the two tables equal. */
export const DECLARED_TYPES: Readonly<{ [ext: string]: string }> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  json: "application/json",
  csv: "text/csv; charset=utf-8",
  html: "text/html; charset=utf-8",
}

const declaredType = (name: string): string => DECLARED_TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream"

const leafDraft = (text: string): Draft => draftOf({ kind: "data", content: [{ kind: "text", text }] }, "world")

const treeDraft = (entries: Readonly<{ [name: string]: Hash }>): Draft => {
  const names = Object.keys(entries).sort()
  const content: Content = [
    { kind: "json", value: { tree: Object.fromEntries(names.map((name) => [name, entries[name] as string])) } },
    ...names.map((name) => ({ kind: "block" as const, block: entries[name] as Hash })),
  ]
  return draftOf({ kind: "data", content }, "world")
}

/** A text leaf's ceiling: a SMALL text IS a tree leaf (diagnostics,
 * manifests, code — context material); a bigger text is a PAYLOAD like
 * any binary — a leaf's whole content rides the tape, and no context
 * wants a megabyte of CSV (the same law that keeps a build log off the
 * record). */
const LEAF_CEILING = 65536

/** The refresh's read bond, keyed by absolute path: an unchanged big
 * file (same mtime and size) keeps its assigned key without re-reading —
 * the workspace re-walks on EVERY tool call, and re-hashing the whole
 * workspace each time is the quadratic cost this kills. Small files
 * stay uncached: their read is the cheap part. */
const hashed = new Map<string, Readonly<{ mtimeMs: number; size: number; blob: Hash }>>()

/**
 * Compose a directory into a closure bundle: drafts in commit order
 * (leaves before roots) with pre-assigned cross-references — an address is a
 * function of content alone, so the tree can be written before it commits.
 *
 * A binary — or over-ceiling — file rides the blob store, never a tree
 * leaf: its child is a `bytes` descriptor whose media type is the file
 * NAME's declaration (extension), never a content sniff; without a
 * blob store such a file refuses, diagnostic where the payload belongs. THE
 * LAZY WORKSPACE: given a blob store, the descriptor commits but the payload does
 * NOT — the disk already holds the stored bytes, and `recall` maps
 * each key to its path so the blob store can restore the payload on first
 * read BY ADDRESS (a botched ffmpeg once assigned 102 frames and the
 * eager mirror copied every one into the blob store forever; 96 were never
 * read). A file that dies unread answers as a tombstone — §9's word. */
export const treeDrafts = (
  dir: string,
  blobs?: BlobStore,
): Readonly<{ root: Hash; drafts: readonly Draft[]; recall: Readonly<{ [blob: string]: string }> }> => {
  const drafts: Draft[] = []
  const seen = new Set<string>()
  const recall: { [blob: string]: string } = {}
  const push = (draft: Draft): Hash => {
    const id = idOf(draft)
    if (!seen.has(id as string)) {
      seen.add(id as string)
      drafts.push(draft)
    }
    return id
  }
  const payload = (path: string, name: string, blob: Hash, size: number): Hash => {
    if (blobs === undefined) {
      throw new Error(`tree: ${path} is not a small UTF-8 text — payloads ride the blob store, not tree leaves`)
    }
    recall[blob as string] = path
    return push(draftOf({ kind: "bytes", blob, mediaType: declaredType(name), size }, "world"))
  }
  const walk = (at: string): Hash => {
    const entries: { [name: string]: Hash } = {}
    for (const name of readdirSync(at).sort()) {
      if (NEVER_CONTENT.has(name)) continue
      const path = join(at, name)
      const stat = lstatSync(path)
      // a symlink is machinery, never content: the workspace's own mirror
      // (workspace/disk pointing back at the partition) would loop the
      // walk, and an aliased tree is not this tree's content
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        entries[name] = walk(path)
      } else if (stat.size > LEAF_CEILING) {
        const held = hashed.get(path)
        const blob =
          held !== undefined && held.mtimeMs === stat.mtimeMs && held.size === stat.size ? held.blob : addressOf(new Uint8Array(readFileSync(path)))
        hashed.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, blob })
        entries[name] = payload(path, name, blob, stat.size)
      } else {
        const bytes = readFileSync(path)
        const text = bytes.toString("utf8")
        entries[name] = Buffer.from(text, "utf8").equals(bytes) ? push(leafDraft(text)) : payload(path, name, addressOf(new Uint8Array(bytes)), bytes.length)
      }
    }
    return push(treeDraft(entries))
  }
  const root = walk(dir)
  return { root, drafts, recall }
}

/**
 * Compose a one-level tree from names to leaf texts — the same manifest
 * convention with no filesystem underneath: the catalog and other
 * in-memory partitions commit through here.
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

/** Read a tree whole: root address → { path: text }. A root that is not a
 * tree record states instead of guessing. */
export const readTree = (read: BlockReader, root: Hash): Readonly<{ [path: string]: string }> => {
  const rootBlock = read(root)
  if (rootBlock === undefined) throw new Error(`tree: unknown root ${root}`)
  if (manifestOf(rootBlock.body) === undefined) {
    throw new Error(`tree: ${root} is not a tree record — a tree carries a json part { tree: { name: address } }`)
  }
  const out: { [path: string]: string } = {}
  const walk = (at: Hash, prefix: string): void => {
    const block = read(at)
    if (block === undefined) throw new Error(`tree: missing record ${at} — the closure did not commit whole`)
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
