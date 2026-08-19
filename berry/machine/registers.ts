import type { Hash } from "../tape/hash.ts"
import type { Name } from "../tape/block.ts"

/**
 * The register file (§5): the processor's own state — NOT tape records.
 * Registers are volatile: power-on writes them from the disk, `bind`
 * re-writes them at run time, and power-off loses them the way silicon
 * loses its registers. Persistence is the disk's concern, never the
 * medium's — the tape carries content, the registers carry configuration.
 */

/** The reserved names: they configure, they never bind. The pins take a
 * block address; `tools` takes a mask of instruction names. One spelling —
 * the instructions and every projection read this set. */
export const CONFIG_PINS = ["system", "model", "after"] as const
export const CONFIG_NAMES: readonly Name[] = [...CONFIG_PINS, "tools"]

export type Registers = {
  system?: Hash
  model?: Hash
  after?: Hash
  tools?: readonly Name[]
  bindings: Map<Name, Hash>
}

export const freshRegisters = (): Registers => ({ bindings: new Map() })

/** The one register write (§7): whether it arrives at power-on or from a
 * recorded bind, a reserved name configures and any other name binds —
 * one road into the file. */
export const writeRegister = (registers: Registers, name: string, bound: Hash | null, tools?: readonly Name[]): void => {
  if (name === "tools") {
    if (tools !== undefined) registers.tools = [...tools]
    return
  }
  if ((CONFIG_PINS as readonly string[]).includes(name)) {
    if (bound === null) delete registers[name as "system" | "model" | "after"]
    else registers[name as "system" | "model" | "after"] = bound
    return
  }
  if (bound === null) registers.bindings.delete(name)
  else registers.bindings.set(name, bound)
}
