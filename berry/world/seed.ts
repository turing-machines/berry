import { existsSync } from "node:fs"
import type { Hash } from "../tape/hash.ts"
import type { HeadId } from "../tape/block.ts"
import type { Machine } from "../machine/machine.ts"
import type { Port } from "./port.ts"
import { manifestOf } from "../tape/block.ts"
import { treeDrafts } from "./tree.ts"

/**
 * The seed directory is the machine's boot disk (§8): power-on lands its
 * closure onto the tape — disk into memory, the MBR read — and the first
 * head boots from its pins: `system.md` becomes the standing declaration,
 * the whole tree stands bound as `seed` for the head to walk. Every
 * power-on re-reads the disk; identical content collapses, so an unchanged
 * seed costs nothing. Restart never re-boots the head: the machine LOADS
 * FROM ITS TAPE — the fold is the whole start, and a head keeps the pins
 * it was born with even when the disk has moved on.
 */
export const seedFrom = (
  machine: Machine,
  port: Port,
  head: HeadId,
  dir: string,
): Readonly<{ root: Hash; booted: boolean }> => {
  if (!existsSync(dir)) {
    throw new Error(`seed: ${dir} does not exist — the machine boots from its seed disk; create it with at least system.md`)
  }
  const { root, drafts } = treeDrafts(dir)
  port.land(drafts)
  if (machine.headOf(head) !== undefined) return { root, booted: false }
  const rootBlock = machine.read(root)
  const system = rootBlock === undefined ? undefined : manifestOf(rootBlock.body)?.["system.md"]
  port.boot(head, undefined, {
    bindings: { seed: root },
    config: { ...(system === undefined ? {} : { system: system as Hash }) },
  })
  return { root, booted: true }
}
