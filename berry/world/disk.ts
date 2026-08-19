import { existsSync } from "node:fs"
import type { Hash } from "../tape/hash.ts"
import type { Bytes } from "../tape/bytes.ts"
import type { Processor } from "../processor/processor.ts"
import type { Handler, RegisterWrite } from "../processor/instructions.ts"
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

/** The partition's one spelling: the closure and its register writes —
 * `system` derives from the root manifest, read from the drafts
 * themselves (an address is a function of content; nothing need land
 * first). Mounting and remounting both speak through here. */
export const partitionOf = (
  dir: string,
  plane?: Bytes,
): Readonly<{ root: Hash; system: Hash | undefined; drafts: readonly Draft[] }> => {
  if (!existsSync(dir)) {
    throw new Error(`disk: ${dir} does not exist — the machine mounts its disk at power-on; create it with at least system.md`)
  }
  const { root, drafts } = treeDrafts(dir, plane)
  const rootDraft = drafts[drafts.length - 1]
  const system = rootDraft === undefined ? undefined : (manifestOf(rootDraft.body)?.["system.md"] as Hash | undefined)
  return { root, system, drafts }
}

export const mountDisk = (processor: Processor, port: Port, dir: string, plane?: Bytes): Readonly<{ root: Hash }> => {
  const { root, system, drafts } = partitionOf(dir, plane)
  port.land(drafts)
  processor.writeRegisters([
    { name: "disk", block: root },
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
    const writes: readonly RegisterWrite[] = [{ name: "disk", block: root }]
    return {
      ...outcome,
      appends: [...(outcome.appends ?? []), ...drafts],
      writes: [...(outcome.writes ?? []), ...writes],
    }
  }
}
