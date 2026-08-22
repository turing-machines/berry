import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { addressOf } from "../tape/hash.ts"
import type { Hash } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import type { Processor } from "../processor/processor.ts"
import { writeRegister } from "../processor/registers.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Handler } from "../processor/handler.ts"
import type { Port } from "./port.ts"
import type { Computer } from "./computer.ts"
import type { Block, Content, Draft } from "../tape/block.ts"
import { manifestOf, plainSegment, recordOfContent, textOfBody } from "../tape/block.ts"
import { treeDrafts } from "./tree.ts"

/**
 * The disk (§7): persistent storage beside the volatile machine. Mounting
 * is power-on's one act over it: the partition commits as a closure onto
 * the tape (disk into memory) and the registers write from its control registers —
 * `system.md` becomes the system declaration, the whole partition
 * stands bound as `disk` to walk. Registers are volatile — EVERY power-on
 * mounts again, the way firmware loads a processor; the tape pays nothing
 * for an unchanged disk: identical records collapse.
 *
 * The partition is ALSO the computer's workspace — one filesystem as the
 * shared memory of both machines: a program writes a file, the remount
 * rides the tool call's own outcome, and the model loads it by path; the
 * operator's classical editors close the same workspace.
 */

/** The partition's register name — the ONE statement every consumer
 * derives from: the mount writes it, the remount moves it, the workspace's
 * mirror links under it, the composition builds model-facing paths
 * from it. */
export const DISK_REGISTER = "disk"

/** The workspace's directory inside the partition, one statement. */
export const WORKSPACE_DIR = "workspace"

/** The uploads folder inside the workspace, one statement: everything the
 * endpoint places on arrival commits HERE — the workspace root stays the
 * programs' own ground, never littered by the mail. */
export const UPLOADS_DIR = "uploads"

/** The names an input gives its attached blocks: the json part carrying
 * { attachments: { address: name } } — wherever it stands in the content
 * (a peer's message leads with its sender; the names ride after). */
export const attachmentNames = (content: Content): Readonly<{ [address: string]: string }> => {
  for (const part of content) {
    if (part.kind !== "json" || !isJsonRecord(part.value)) continue
    const held = part.value["attachments"]
    if (isJsonRecord(held)) return Object.fromEntries(Object.entries(held).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
  }
  return {}
}

const utf8 = new TextEncoder()

/** A record is written at a path, one law for every endpoint: a TREE as a folder
 * (its children under the manifest's plain segments — the only names it
 * takes — each checked out through here again), a PAYLOAD as a file (a
 * payload the blob store lacks writes nothing — the descriptor stands as its
 * tombstone), a text LEAF as a file; a trace record commits nothing. */
export const checkout = (read: BlockReader, blobs: Pick<BlobStore, "has" | "read">, computer: Pick<Computer, "writeFile">, path: string, block: Block): void => {
  const manifest = manifestOf(block.body)
  if (manifest !== undefined) {
    for (const [name, address] of Object.entries(manifest)) {
      const child = read(address as Hash)
      if (plainSegment(name) && child !== undefined) checkout(read, blobs, computer, `${path}/${name}`, child)
    }
  } else if (block.body.kind === "bytes") {
    if (blobs.has(block.body.blob)) computer.writeFile(path, blobs.read(block.body.blob))
  } else if (block.body.kind === "data") computer.writeFile(path, utf8.encode(textOfBody(block.body)))
}

/**
 * THE ATTACHMENT LAW, one statement for every endpoint: an input's NAMED
 * blocks are workspace files from the moment the input arrives — a named
 * payload is written at uploads/<name>, a named TREE is written as the folder
 * uploads/<name>/… — BEFORE the input wakes the machine, so the model
 * reaches for the very name the input's json writes and it is simply
 * there (a live model reached for an attached video by its name on pure
 * instinct and met "No such file"). ONE folder holds the mail (the
 * workspace root stays the programs' own ground), and NAMES only
 * (separators tamed, plain segments): a sha256 address is the language
 * processor's memory, never the computer's. A nameless block stays
 * tape-only; a named text leaf is a file like any leaf of a tree; a
 * payload the blob store lacks writes nothing — the descriptor stands as its
 * tombstone. The operator's composer and a peer's message place through
 * here alike.
 */
export const checkoutAttachments = (read: BlockReader, blobs: BlobStore, computer: Pick<Computer, "writeFile">, content: Content): void => {
  for (const [address, written] of Object.entries(attachmentNames(content))) {
    const name = written.replaceAll(/[/\\]/g, "_")
    const block = read(address as Hash)
    if (plainSegment(name) && block !== undefined) checkout(read, blobs, computer, `${UPLOADS_DIR}/${name}`, block)
  }
}

/**
 * THE SEED LAW: the seed is the boot IMAGE — the primal declaration,
 * the routines — and a machine's disk is BORN from it, never shared
 * with it. A new machine's first power-on copies the seed into its own
 * disk (inside the machine's directory, beside the tape and the
 * blob store: one directory IS one machine, wherever it runs); from that
 * moment the disk is the machine's own — the model rewrites its
 * prompts, programs write the workspace — and the seed stays pristine.
 * Erasing the machine's directory erases the disk with the tape, so a
 * fresh start is ALWAYS a fresh copy of the seed. Returns whether it
 * provisioned (an existing disk is never touched).
 */
export const provisionDisk = (seedDir: string, diskDir: string): boolean => {
  if (existsSync(diskDir)) return false
  if (!existsSync(seedDir)) {
    throw new Error(`disk: no seed at ${seedDir} — a machine is born from the seed; create it with at least system.md`)
  }
  cpSync(seedDir, diskDir, { recursive: true })
  mkdirSync(join(diskDir, WORKSPACE_DIR), { recursive: true }) // the workspace starts empty — droppings are the machine's, never the seed's
  return true
}

/**
 * THE WORKSPACE'S MIRROR: one addressing vocabulary across both worlds.
 * Programs run with the workspace as their working directory, and the
 * model writes machine paths (`disk/workspace/<file>`) — a live model
 * put that very notation into ffmpeg's own argv and met "No such file".
 * One symlink (`<workspace>/disk` → the partition) makes the machine's
 * notation TRUE inside any shell command: `disk/workspace/f` from the
 * workspace IS `f`. Idempotent; the tree walk never follows symlinks,
 * so the loop this creates on the filesystem is unrepresentable on the
 * tape.
 */
export const mirrorWorkspace = (diskDir: string, workspace: string): void => {
  mkdirSync(workspace, { recursive: true })
  const at = join(workspace, DISK_REGISTER)
  try {
    lstatSync(at) // whatever stands (the mirror, or the user's own entry) stands
  } catch {
    symlinkSync(diskDir, at, "dir")
  }
}

/**
 * The workspace's cwd for the LOOK (§7): a program in the workspace names
 * its files bare, and the model, standing beside it, does the same — a
 * bare name that resolves nowhere retries as `<workspace>/<name>` before
 * its fault stands (a live bundle of six bare loads once stated six
 * name_unknowns for files one prefix away). The retry's pair is the
 * record when it commits; both misses keep the original diagnostic.
 */
export const cwdFallback = (handler: Handler, cwd: string): Handler => {
  return async (ctx) => {
    const outcome = await handler(ctx)
    const record = recordOfContent(outcome.content)
    if (record?.["fault"] !== "name_unknown") return outcome
    const observed = record["observed"]
    if (typeof observed !== "string" || observed === "" || observed.includes("/") || observed.startsWith("sha256:")) return outcome
    const retry = await handler({ ...ctx, args: { name: `${cwd}/${observed}` } })
    return typeof recordOfContent(retry.content)?.["fault"] === "string" ? outcome : retry
  }
}

/**
 * THE LAZY WORKSPACE'S RESTORER: the refresh assigns a workspace file's key
 * and commits its descriptor, but the payload enters the blob store on first
 * read BY ADDRESS — the disk already holds the stored bytes, and an
 * eager mirror once copied 102 botched ffmpeg frames into the blob store
 * forever (96 never read; `npm install` would be fatal). `index`
 * remembers key → path; a restore verifies the content against its key
 * (the address law: wrong bytes cannot be served), so a changed file
 * simply fails to answer for the OLD key, and a file that died unread
 * answers as a tombstone — §9's own word.
 */
export type LazyBlobStore = BlobStore & { index: (map: Readonly<{ [blob: string]: string }>) => void }

export const lazyBlobStore = (inner: BlobStore): LazyBlobStore => {
  let paths: Readonly<{ [blob: string]: string }> = {}
  const restore = (hash: Hash): boolean => {
    if (inner.has(hash)) return true
    const at = paths[hash as string]
    if (at === undefined) return false
    try {
      const bytes = new Uint8Array(readFileSync(at))
      if (addressOf(bytes) !== hash) return false
      inner.write(bytes)
      return true
    } catch {
      return false
    }
  }
  return {
    write: (bytes) => inner.write(bytes),
    writeStream: (chunks) => inner.writeStream(chunks),
    has: (hash) => restore(hash),
    read: (hash) => {
      restore(hash)
      return inner.read(hash)
    },
    readRange: (hash, start, end) => {
      restore(hash)
      return inner.readRange(hash, start, end)
    },
    // merge, never replace: a stale path fails its verify harmlessly,
    // while the newest walk always wins the key it re-writes
    index: (map) => {
      paths = { ...paths, ...map }
    },
  }
}

/** The blob store a partition commits on: any blob store takes the descriptors; one
 * that can INDEX (the lazy blob store) takes the walk's key → path map
 * too. A plain blob store (a grant fixture, a test) just stays eagerless —
 * nothing restores, tombstones answer. */
type PartitionBlobStore = BlobStore & Partial<Pick<LazyBlobStore, "index">>

/** The partition's one statement: the closure and its register writes —
 * `system` derives from the root manifest, read from the drafts
 * themselves (an address is a function of content; nothing need commit
 * first). Mounting and remounting both speak through here, and both
 * feed the walk's index to the lazy blob store. */
export const partitionOf = (
  dir: string,
  blobs?: PartitionBlobStore,
): Readonly<{ root: Hash; system: Hash | undefined; drafts: readonly Draft[] }> => {
  if (!existsSync(dir)) {
    throw new Error(`disk: ${dir} does not exist — the machine's disk is provisioned from the seed at power-on (provisionDisk)`)
  }
  const { root, drafts, index } = treeDrafts(dir, blobs)
  blobs?.index?.(index)
  const rootDraft = drafts[drafts.length - 1]
  const system = rootDraft === undefined ? undefined : (manifestOf(rootDraft.body)?.["system.md"] as Hash | undefined)
  return { root, system, drafts }
}

export const mountDisk = (processor: Processor, port: Port, dir: string, blobs?: PartitionBlobStore): Readonly<{ root: Hash }> => {
  const { root, system, drafts } = partitionOf(dir, blobs)
  port.commit(drafts)
  const registers = processor.state().registers
  writeRegister(registers, { name: DISK_REGISTER, block: root })
  if (system !== undefined) writeRegister(registers, { name: "system", block: system })
  return { root }
}

/** The one decorator of "a partition rides the tool call's outcome": the
 * snapshot's closure appends after the pair (idempotent — an unchanged
 * partition appends nothing) and the register moves, so the model's next
 * look reads the partition as it stands. The workspace and the roster
 * (world/peer.ts rosterRemounting) remount through this single spelling. */
export const partitionRemounting = (handler: Handler, register: string, snapshot: () => Readonly<{ root: Hash; drafts: readonly Draft[] }>): Handler => {
  return async (ctx) => {
    const outcome = await handler(ctx)
    const { root, drafts } = snapshot()
    return {
      ...outcome,
      appends: [...(outcome.appends ?? []), ...drafts],
      writes: [...(outcome.writes ?? []), { name: register, block: root }],
    }
  }
}

/**
 * The workspace: wrap a handler whose tool call may touch the shared filesystem
 * so the partition's closure rides its outcome, and the model's next look
 * resolves the new file by path. The `system` register deliberately stays
 * untouched — restoring it is a power-on act, and the running context may
 * be a switched-in process whose declaration is not the disk's.
 */
export const remounting = (handler: Handler, dir: string, blobs?: PartitionBlobStore): Handler =>
  partitionRemounting(handler, DISK_REGISTER, () => partitionOf(dir, blobs))
