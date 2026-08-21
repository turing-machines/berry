import type { Hash } from "../tape/hash.ts"
import { parseAddress } from "../tape/hash.ts"
import { manifestOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"
import { isControlRegister } from "./registers.ts"

/**
 * Address translation (§2.1/§5) — the addressing law, stated once for
 * every reader of a name: a written address pins; a name resolves in the
 * register file; a path (`disk/system.md`) resolves its first segment
 * there and walks tree manifests — late at the root, pinned below. The
 * exact bound word always wins over a walk. Termination is by
 * construction: manifest values address earlier records, so a walk can
 * only descend into the past. A derivation over the registers and the
 * tape — it writes nothing; the instructions, the world's tools and the
 * monitor's services all resolve through here.
 */

/** One namespace, read side: the control registers answer resolution beside
 * the bindings — memory-mapped, PDP-11 style, no special tool call. `tools`
 * is the PSW mask, not an address — it never resolves. */
const registerOf = (registers: Registers, name: string): Hash | undefined =>
  isControlRegister(name) ? registers[name] : registers.bindings.get(name)

export const resolve = (read: BlockReader, registers: Registers, value: string): Hash | undefined => {
  const pinned = parseAddress(value)
  if (pinned !== undefined) return pinned
  const exact = registerOf(registers, value)
  if (exact !== undefined) return exact
  if (!value.includes("/")) return undefined
  const [root, ...restRaw] = value.split("/")
  const rest = restRaw.filter((held) => held !== "")
  if (root === undefined || rest.length === 0) return undefined
  let cursor = registerOf(registers, root)
  for (const segment of rest) {
    if (cursor === undefined) return undefined
    const block = read(cursor)
    if (block === undefined) return undefined
    cursor = manifestOf(block.body)?.[segment] as Hash | undefined
  }
  return cursor
}
