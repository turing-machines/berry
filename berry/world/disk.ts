import { existsSync } from "node:fs"
import type { Hash } from "../tape/hash.ts"
import type { Machine } from "../machine/machine.ts"
import type { Port } from "./port.ts"
import { manifestOf } from "../tape/block.ts"
import { treeDrafts } from "./tree.ts"

/**
 * The disk (§7): persistent storage beside the volatile machine. The
 * directory is its boot partition; power-on reads it and the exchange
 * rides the one unit of exchange — a closure lands onto the tape (disk
 * into memory, the MBR read) and the registers write from its pins:
 * `system.md` becomes the standing declaration, the whole partition
 * stands bound as `disk` to walk. Registers are volatile — EVERY power-on
 * boots from the disk again, the way firmware loads a processor; the tape
 * pays nothing for an unchanged disk: identical records collapse.
 */
export const bootFromDisk = (machine: Machine, port: Port, dir: string): Readonly<{ root: Hash }> => {
  if (!existsSync(dir)) {
    throw new Error(`disk: ${dir} does not exist — the machine boots from its disk; create it with at least system.md`)
  }
  const { root, drafts } = treeDrafts(dir)
  port.land(drafts)
  const rootBlock = machine.read(root)
  const system = rootBlock === undefined ? undefined : manifestOf(rootBlock.body)?.["system.md"]
  machine.boot([
    { name: "disk", block: root },
    ...(system === undefined ? [] : [{ name: "system", block: system as Hash }]),
  ])
  return { root }
}
