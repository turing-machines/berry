import { existsSync } from "node:fs"
import type { Hash } from "../tape/hash.ts"
import type { Machine } from "../machine/machine.ts"
import type { Port } from "./port.ts"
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
 */
export const mountDisk = (machine: Machine, port: Port, dir: string): Readonly<{ root: Hash }> => {
  if (!existsSync(dir)) {
    throw new Error(`disk: ${dir} does not exist — the machine mounts its disk at power-on; create it with at least system.md`)
  }
  const { root, drafts } = treeDrafts(dir)
  port.land(drafts)
  const rootBlock = machine.read(root)
  const system = rootBlock === undefined ? undefined : manifestOf(rootBlock.body)?.["system.md"]
  machine.writeRegisters([
    { name: "disk", block: root },
    ...(system === undefined ? [] : [{ name: "system", block: system as Hash }]),
  ])
  return { root }
}
