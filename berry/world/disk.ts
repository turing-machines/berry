import { cpSync, closeSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { addressOf, textOfBytes } from "../tape/hash.ts"
import type { Draft } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Tape } from "../tape/tape.ts"
import { verifyRead } from "../tape/tape.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes, descriptorOf, payloadOf } from "../tape/blob-store.ts"
import { manifestOf, treeOf, walk } from "./tree.ts"

/**
 * THE DISK — the machine's own files beside its tape, and THE FOLD that
 * carries them into memory: power-on walks the disk into one closure (a
 * tree of trees over the manifest convention, world/tree.ts) and appends
 * it — identical records collapse, so an unchanged disk costs nothing and
 * a changed file costs exactly its path to the root. The root is the name
 * the machine is born holding (the port writes it into the genesis beside
 * the system text, `system.md`): the closure the machine starts from IS
 * the seed's fold.
 *
 * THE SEED LAW: the repo carries the SEED — the boot image, the system
 * text and the routines — and a machine's disk is BORN from it,
 * never shared with it: a new machine's first power-on copies the seed
 * into `<dir>/disk` (inside the machine's directory, beside the tape and
 * the leaves: one directory IS one machine), and from that moment the
 * disk is the machine's own — erasing the directory erases the disk with
 * the tape, so a fresh start is always a fresh copy of the seed.
 */
export const DISK_DIR = "disk"

/** The system text a machine is born with — the file at the disk's root. */
export const SYSTEM_FILE = "system.md"

/** Directories that are machinery, never content. */
const NEVER_CONTENT: ReadonlySet<string> = new Set([".git", "node_modules", ".run"])

/** A text leaf's ceiling: a small UTF-8 text IS a record of its own
 * (a routine, a note — context material); a bigger or binary file is a
 * PAYLOAD — a chunk tree of leaves behind a descriptor, read off the
 * leaves when loaded. */
export const LEAF_CEILING = 65536

/** Returns whether it provisioned — an existing disk is never touched. */
export const provisionDisk = (seedDir: string, diskDir: string): boolean => {
  if (existsSync(diskDir)) return false
  if (!existsSync(seedDir)) throw new Error(`disk: no seed at ${seedDir} — a machine is born from the seed; create it with at least ${SYSTEM_FILE}`)
  cpSync(seedDir, diskDir, { recursive: true })
  return true
}

/**
 * THE DISK'S LEAVES: a leaf store that keeps no copy of what the disk
 * already holds. The walk INDEXES each leaf at its file and offset under a
 * bond (the file's size and mtime at the walk); `has` answers from the
 * index while the bond holds (M3 at the descriptor's append); `read`
 * serves the slice verified by its own address — the read law: a file
 * that changed cannot answer for the old name — and keeps the copy in the
 * inner store from then on (a payload the machine actually read stands
 * like every other leaf). Whatever else is written (a fetched page) goes
 * to the inner store as before. An unchanged file (same size and mtime)
 * answers its last descriptor without a read, so a re-walk of a large
 * disk costs a stat per file.
 */
export type DiskLeaves = BlobStore &
  Readonly<{
    /** the descriptor of one file of the disk — its leaves indexed, never copied */
    describe: (path: string, mediaType: string) => Promise<Draft>
  }>

type Standing = Readonly<{ path: string; offset: number; size: number; mtimeMs: number; fileSize: number }>

export const diskLeaves = (inner: BlobStore): DiskLeaves => {
  const index = new Map<string, Standing>() // leaf → where it stands on the disk
  const described = new Map<string, Readonly<{ mtimeMs: number; size: number; mediaType: string; draft: Draft }>>() // file → its descriptor under the bond
  const bonded = (at: Standing): boolean => {
    try {
      const stat = statSync(at.path)
      return stat.size === at.fileSize && stat.mtimeMs === at.mtimeMs
    } catch {
      return false
    }
  }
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
  return {
    write: (bytes) => inner.write(bytes),
    has: (hash) => inner.has(hash) || (index.has(hash as string) && bonded(index.get(hash as string) as Standing)),
    read: (hash) => {
      if (inner.has(hash)) return inner.read(hash)
      const at = index.get(hash as string)
      if (at === undefined) throw new Error(`bytes: unknown leaf ${hash}`)
      let bytes: Uint8Array
      try {
        bytes = sliceOf(at)
      } catch {
        throw new Error(`bytes: unknown leaf ${hash}`) // the file died unread: no leaf answers for it
      }
      verifyRead("leaf", hash, bytes)
      inner.write(bytes)
      return bytes
    },
    describe: async (path, mediaType) => {
      const stat = statSync(path)
      const held = described.get(path)
      if (held !== undefined && held.mtimeMs === stat.mtimeMs && held.size === stat.size && held.mediaType === mediaType) return held.draft
      let offset = 0
      // the walk's write port for this file: the one cutter (descriptorOf) names the leaves; this port records where each stands
      const indexing: BlobStore = {
        write: (leaf) => {
          const hash = addressOf("leaf", leaf)
          index.set(hash as string, { path, offset, size: leaf.length, mtimeMs: stat.mtimeMs, fileSize: stat.size })
          offset += leaf.length
          return hash
        },
        read: (hash) => inner.read(hash),
        has: (hash) => inner.has(hash),
      }
      const draft = await descriptorOf(indexing, createReadStream(path) as AsyncIterable<Uint8Array>, mediaType, "world")
      described.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, mediaType, draft })
      return draft
    },
  }
}

/**
 * THE FOLD of a directory into a closure: drafts in commit order (leaves
 * before roots), every cross-reference pre-assigned — an address is a
 * function of content alone, so the tree is written before it commits.
 * Names sorted; machinery and symlinks skipped (a symlink is an alias,
 * never this tree's content, and a loop is unrepresentable on the tape);
 * a small UTF-8 file is a text record, anything else a payload whose
 * media type is the NAME's declaration (`mediaTypeOf` — the world's
 * naming convention, never a sniff).
 */
export const treeDrafts = async (dir: string, leaves: DiskLeaves, mediaTypeOf: (name: string) => string): Promise<Readonly<{ root: Hash; drafts: readonly Draft[] }>> => {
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
      entries[name] = text === undefined ? push(await leaves.describe(path, mediaTypeOf(name))) : push(draftOf({ kind: "data", content: [{ kind: "text", text }] }, "world"))
    }
    return push(treeOf(entries))
  }
  const root = await walkDir(dir)
  return { root, drafts }
}

/** MOUNT: the disk's fold appended onto the tape — idempotent, leaves
 * before roots (M3 by construction); answers the root. */
export const mountDisk = async (tape: Tape, diskDir: string, leaves: DiskLeaves, mediaTypeOf: (name: string) => string): Promise<Hash> => {
  if (!existsSync(diskDir)) throw new Error(`disk: ${diskDir} does not exist — the machine's disk is provisioned from the seed at power-on (provisionDisk)`)
  const { root, drafts } = await treeDrafts(diskDir, leaves, mediaTypeOf)
  for (const draft of drafts) tape.append(draft)
  return root
}

/** The system text a mounted disk carries: `system.md` at its root, or nothing. */
export const systemOf = (read: BlockReader, disk: Hash): string | undefined => {
  const named = walk(read, disk, SYSTEM_FILE)
  const block = named === undefined ? undefined : read(named)
  if (block === undefined) return undefined
  return contentOfBody(block.body)
    .map((part) => (part.kind === "text" ? part.text : ""))
    .join("")
}

/**
 * CHECKOUT — the fold run backwards: a tree written at a path by the one
 * law a tree becomes files — a tree is a folder (its children under the
 * manifest's names), a payload is a file (its leaves concatenated; a
 * payload whose leaf the store lacks writes nothing), a text record is a
 * file. The shell road's `read` and any endpoint that lays a tree onto a
 * disk write through here. Returns how many files were written.
 */
export const checkout = (read: BlockReader, leaves: Pick<BlobStore, "has" | "read">, root: Hash, at: string): number => {
  const block = read(root)
  if (block === undefined) return 0
  const manifest = manifestOf(block.body)
  if (manifest !== undefined) {
    let written = 0
    for (const [name, child] of Object.entries(manifest)) written += checkout(read, leaves, child, join(at, name))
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

