import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { isJsonRecord, mintHash } from "../tape/hash.ts"
import type { Hash } from "../tape/hash.ts"
import type { Bytes } from "../tape/bytes.ts"
import type { Processor } from "../processor/processor.ts"
import type { Handler } from "../processor/instructions.ts"
import type { Port } from "./port.ts"
import type { Draft } from "../tape/block.ts"
import { manifestOf } from "../tape/block.ts"
import { treeDrafts } from "./tree.ts"

/**
 * The disk (§7): persistent storage beside the volatile machine. Mounting
 * is power-on's one act over it: the partition lands as a closure onto
 * the tape (disk into memory) and the registers write from its pins —
 * `system.md` becomes the standing declaration, the whole partition
 * stands bound as `disk` to walk. Registers are volatile — EVERY power-on
 * mounts again, the way firmware loads a processor; the tape pays nothing
 * for an unchanged disk: identical records collapse.
 *
 * The partition is ALSO the computer's workspace — one filesystem as the
 * shared memory of both machines: a program writes a file, the remount
 * rides the gesture's own outcome, and the model loads it by path; the
 * operator's classical editors close the same ring.
 */

/** The partition's register name — the ONE spelling every consumer
 * derives from: the mount writes it, the remount moves it, the ring's
 * mirror links under it, the composition builds model-facing paths
 * from it. */
export const DISK_REGISTER = "disk"

/** The ring's directory inside the partition, one spelling. */
export const WORKSPACE_DIR = "workspace"

/** The uploads folder inside the ring, one spelling: everything the
 * door places on arrival lands HERE — the workspace root stays the
 * programs' own ground, never littered by the mail. */
export const UPLOADS_DIR = "uploads"

/**
 * THE SEED LAW: the seed is the boot IMAGE — the primal declaration,
 * the routines — and a machine's disk is BORN from it, never shared
 * with it. A new machine's first power-on copies the seed into its own
 * disk (inside the machine's directory, beside the tape and the
 * plane: one directory IS one machine, wherever it runs); from that
 * moment the disk is the machine's own — the model rewrites its
 * prompts, programs write the workspace — and the seed stays pristine.
 * Erasing the machine's directory erases the disk with the tape, so a
 * fresh start is ALWAYS a fresh copy of the seed. Returns whether it
 * provisioned (a standing disk is never touched).
 */
export const provisionDisk = (seedDir: string, diskDir: string): boolean => {
  if (existsSync(diskDir)) return false
  if (!existsSync(seedDir)) {
    throw new Error(`disk: no seed at ${seedDir} — a machine is born from the seed; create it with at least system.md`)
  }
  cpSync(seedDir, diskDir, { recursive: true })
  mkdirSync(join(diskDir, WORKSPACE_DIR), { recursive: true }) // the ring starts empty — droppings are the machine's, never the seed's
  return true
}

/**
 * THE RING'S MIRROR: one addressing vocabulary across both worlds.
 * Programs run with the workspace as their working directory, and the
 * model spells machine paths (`disk/workspace/<file>`) — a live model
 * put that very spelling into ffmpeg's own argv and met "No such file".
 * One symlink (`<workspace>/disk` → the partition) makes the machine's
 * spelling TRUE inside any shell command: `disk/workspace/f` from the
 * workspace IS `f`. Idempotent; the tree walk never follows symlinks,
 * so the loop this creates on the filesystem is unrepresentable on the
 * tape.
 */
export const mirrorRing = (diskDir: string, workspace: string): void => {
  mkdirSync(workspace, { recursive: true })
  const at = join(workspace, DISK_REGISTER)
  try {
    lstatSync(at) // whatever stands (the mirror, or the user's own entry) stands
  } catch {
    symlinkSync(diskDir, at, "dir")
  }
}

/**
 * The ring's cwd for the LOOK (§7): a program in the workspace names
 * its files bare, and the model, standing beside it, does the same — a
 * bare name that resolves nowhere retries as `<ring>/<name>` before
 * its fault stands (a live bundle of six bare loads once taught six
 * name_unknowns for files one prefix away). The retry's pair is the
 * record when it lands; both misses keep the original teaching.
 */
export const ringFallback = (handler: Handler, ring: string): Handler => {
  return async (ctx) => {
    const outcome = await handler(ctx)
    const record = outcome.content[0]
    if (record?.kind !== "json" || !isJsonRecord(record.value) || record.value["fault"] !== "name_unknown") return outcome
    const observed = record.value["observed"]
    if (typeof observed !== "string" || observed === "" || observed.includes("/") || observed.startsWith("sha256:")) return outcome
    const retry = await handler({ ...ctx, args: { name: `${ring}/${observed}` } })
    const again = retry.content[0]
    const failed = again?.kind === "json" && isJsonRecord(again.value) && typeof again.value["fault"] === "string"
    return failed ? outcome : retry
  }
}

/**
 * THE LAZY RING'S RESTORER: the refresh mints a workspace file's key
 * and lands its descriptor, but the payload enters the plane on first
 * read BY ADDRESS — the disk already holds the standing bytes, and an
 * eager mirror once copied 102 botched ffmpeg frames into the plane
 * forever (96 never read; `npm install` would be fatal). `recall`
 * remembers key → path; a restore verifies the content against its key
 * (the address law: wrong bytes cannot be served), so a changed file
 * simply fails to answer for the OLD key, and a file that died unread
 * answers as a tombstone — §9's own word.
 */
export type RestoringBytes = Bytes & { recall: (map: Readonly<{ [blob: string]: string }>) => void }

export const restoringBytes = (inner: Bytes): RestoringBytes => {
  let paths: Readonly<{ [blob: string]: string }> = {}
  const restore = (hash: Hash): boolean => {
    if (inner.has(hash)) return true
    const at = paths[hash as string]
    if (at === undefined) return false
    try {
      const bytes = new Uint8Array(readFileSync(at))
      if ((mintHash(bytes) as string) !== (hash as string)) return false
      inner.write(bytes)
      return true
    } catch {
      return false
    }
  }
  return {
    write: (bytes) => inner.write(bytes),
    pour: (chunks) => inner.pour(chunks),
    has: (hash) => restore(hash),
    read: (hash) => {
      restore(hash)
      return inner.read(hash)
    },
    serve: (hash, start, end) => {
      restore(hash)
      return inner.serve(hash, start, end)
    },
    // merge, never replace: a stale path fails its verify harmlessly,
    // while the newest walk always wins the key it re-spells
    recall: (map) => {
      paths = { ...paths, ...map }
    },
  }
}

/** The restorer seam, duck-typed: the ring feeds its recall to a plane
 * that can take it; a plain plane (a grant rig, a test) just stays
 * eagerless — nothing restores, tombstones answer. */
const recallTo = (plane: Bytes | undefined, map: Readonly<{ [blob: string]: string }>): void => {
  if (plane !== undefined && typeof (plane as Partial<RestoringBytes>).recall === "function") {
    ;(plane as RestoringBytes).recall(map)
  }
}

/** The partition's one spelling: the closure and its register writes —
 * `system` derives from the root manifest, read from the drafts
 * themselves (an address is a function of content; nothing need land
 * first). Mounting and remounting both speak through here, and both
 * feed the walk's recall to the restoring plane. */
export const partitionOf = (
  dir: string,
  plane?: Bytes,
): Readonly<{ root: Hash; system: Hash | undefined; drafts: readonly Draft[] }> => {
  if (!existsSync(dir)) {
    throw new Error(`disk: ${dir} does not exist — the machine's disk is provisioned from the seed at power-on (provisionDisk)`)
  }
  const { root, drafts, recall } = treeDrafts(dir, plane)
  recallTo(plane, recall)
  const rootDraft = drafts[drafts.length - 1]
  const system = rootDraft === undefined ? undefined : (manifestOf(rootDraft.body)?.["system.md"] as Hash | undefined)
  return { root, system, drafts }
}

export const mountDisk = (processor: Processor, port: Port, dir: string, plane?: Bytes): Readonly<{ root: Hash }> => {
  const { root, system, drafts } = partitionOf(dir, plane)
  port.land(drafts)
  processor.writeRegisters([
    { name: DISK_REGISTER, block: root },
    ...(system === undefined ? [] : [{ name: "system", block: system }]),
  ])
  return { root }
}

/**
 * The ring: wrap a handler whose gesture may touch the shared filesystem
 * so the partition's closure rides its outcome — appends land after the
 * pair, the `disk` register moves, and the model's next look resolves the
 * new file by path. Idempotent: an unchanged disk appends nothing new.
 * The `system` register deliberately stays untouched — restoring it is a
 * power-on act, and the running context may be a switched-in process
 * whose declaration is not the disk's.
 */
export const remounting = (handler: Handler, dir: string, plane?: Bytes): Handler => {
  return async (ctx) => {
    const outcome = await handler(ctx)
    const { root, drafts } = partitionOf(dir, plane)
    return {
      ...outcome,
      appends: [...(outcome.appends ?? []), ...drafts],
      writes: [...(outcome.writes ?? []), { name: DISK_REGISTER, block: root }],
    }
  }
}
