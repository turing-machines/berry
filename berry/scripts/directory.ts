import { closeSync, createReadStream, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { hashOf, textOfBytes } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { verifyRead } from "../tape/tape.ts"
import { concatBytes, descriptorOf, payloadOf } from "../tape/blob-store.ts"
import { entriesOf, treeOf } from "../tape/tree.ts"

/**
 * THE DIRECTORY AS A CLOSURE — a shell utility, OUTSIDE the machine: the
 * world's files folded into a closure (the bundle the machine's memory
 * takes in by the import law) and a closure laid back out as files. The
 * machine has no disk and knows no directory: its memory is the tape, and
 * the one unit of exchange between that memory and the world is the
 * closure — this file is one of the world's converters, the way a
 * bootloader or `tar` stands beside a machine, never inside it.
 *
 * THE FOLD: drafts in commit order (leaves before roots), every
 * cross-reference pre-assigned — a hash is a function of content alone,
 * so the tree is written before it commits. Names sorted; machinery and
 * symlinks skipped (a symlink is an alias, never this tree's content, and
 * a loop is unrepresentable on the tape); a small UTF-8 file is a text
 * record, anything else a payload — a chunk tree of leaves behind a
 * descriptor — whose media type is the NAME's declaration (`mediaTypeOf`
 * — the world's naming convention, never a sniff). Identical records
 * collapse on the tape, so an unchanged directory folded again costs
 * nothing and a changed file costs exactly its path to the root.
 *
 * A CLOSURE STREAMS, always — out of here as in to the machine: the fold
 * holds no payload in memory. Its leaf store is MAPPED onto the files
 * (`mappedLeaves`): the cutter names the leaves as the file streams by,
 * the store records where each stands (file, offset, size) and serves it
 * as a slice when the bundle streams out — verified by its own hash, so a
 * file that changed between the fold and the stream cannot answer for
 * the old name.
 */

/** Directories that are machinery, never content. */
const NEVER_CONTENT: ReadonlySet<string> = new Set([".git", "node_modules", ".run"])

/** A text leaf's ceiling: a small UTF-8 text IS a record of its own
 * (a routine, a note — context material); a bigger or binary file is a
 * PAYLOAD — a chunk tree of leaves behind a descriptor, read off the
 * leaves when loaded. */
export const LEAF_CEILING = 65536

type Standing = Readonly<{ path: string; offset: number; size: number }>

/** A leaf store over the world's files: `write` records where the leaf stands (the cutter hands it the bytes as the
 * file streams by), `has`/`read` answer from the index — the slice re-read and verified. */
export const mappedLeaves = (): BlobStore & Readonly<{ mapping: (path: string) => BlobStore }> => {
  const index = new Map<string, Standing>()
  const sliceOf = (at: Standing): Uint8Array => {
    const fd = openSync(at.path, "r")
    try {
      const bytes = new Uint8Array(at.size)
      readSync(fd, bytes, 0, at.size, at.offset)
      return bytes
    } finally {
      closeSync(fd)
    }
  }
  const store: BlobStore = {
    write: () => {
      throw new Error("mapped leaves: written through a file's mapping alone")
    },
    has: (hash) => index.has(hash as string),
    read: (hash) => {
      const at = index.get(hash as string)
      if (at === undefined) throw new Error(`mapped leaves: unknown leaf ${hash}`)
      return verifyRead("leaf", hash, sliceOf(at))
    },
  }
  return {
    ...store,
    /** the write port for one file: the cutter's leaves land in the index at their offsets, in order */
    mapping: (path) => {
      let offset = 0
      return {
        write: (leaf) => {
          const hash = hashOf("leaf", leaf)
          index.set(hash as string, { path, offset, size: leaf.length })
          offset += leaf.length
          return hash
        },
        has: store.has,
        read: store.read,
      }
    },
  }
}

export const treeDrafts = async (dir: string, leaves: ReturnType<typeof mappedLeaves>, mediaTypeOf: (name: string) => string): Promise<Readonly<{ root: Hash; drafts: readonly Draft[] }>> => {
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
  const walkDir = async (at: string): Promise<Hash> => {
    const entries: { [name: string]: Hash } = {}
    for (const name of readdirSync(at).sort()) {
      if (NEVER_CONTENT.has(name)) continue
      const path = join(at, name)
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        entries[name] = await walkDir(path)
        continue
      }
      let text: string | undefined
      if (stat.size <= LEAF_CEILING) {
        try {
          text = textOfBytes(new Uint8Array(readFileSync(path)))
        } catch {
          text = undefined // not words: a payload
        }
      }
      entries[name] =
        text === undefined
          ? push(await descriptorOf(leaves.mapping(path), createReadStream(path) as AsyncIterable<Uint8Array>, mediaTypeOf(name), "world"))
          : push(draftOf({ kind: "data", content: [{ kind: "text", text }] }, "world"))
    }
    return push(treeOf(entries))
  }
  const root = await walkDir(dir)
  return { root, drafts }
}

/**
 * CHECKOUT — the fold run backwards: a tree written at a path by the one
 * law a tree becomes files — a tree is a folder (its children under the
 * tree's entries), a payload is a file (its leaves concatenated; a
 * payload whose leaf the store lacks writes nothing), a text record is a
 * file. Returns how many files were written.
 */
export const checkout = (read: BlockReader, leaves: Pick<BlobStore, "has" | "read">, root: Hash, at: string): number => {
  const block = read(root)
  if (block === undefined) return 0
  const entries = entriesOf(block.body)
  if (entries !== undefined) {
    let written = 0
    for (const [name, child] of Object.entries(entries)) written += checkout(read, leaves, child, join(at, name))
    return written
  }
  let bytes: Uint8Array | undefined
  if (block.body.kind === "bytes") {
    if (block.body.chunks.every((chunk) => leaves.has(chunk.leaf))) bytes = concatBytes([...payloadOf(leaves, block.body)])
  } else if (block.body.kind === "data") {
    bytes = new TextEncoder().encode(contentOfBody(block.body).map((part) => (part.kind === "text" ? part.text : "")).join(""))
  }
  if (bytes === undefined) return 0
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, bytes)
  return 1
}
