import type { HeadId } from "../tape/block.ts"
import type { Machine } from "../machine/machine.ts"
import type { Port } from "./port.ts"

/**
 * The virgin-tape seed (§7): a machine LOADS FROM ITS TAPE — when the tape
 * already holds the head, nothing happens and the fold is the whole start.
 * Only on an empty tape does the world land the standing declaration and
 * power the head on, through the port's own gestures. Restart never
 * re-seeds: the tape is the truth.
 */
export const seedHead = (machine: Machine, port: Port, head: HeadId, system: string): boolean => {
  if (machine.headOf(head) !== undefined) return false
  const pin = port.place(system)
  port.boot(head, undefined, { config: { system: pin } })
  return true
}
