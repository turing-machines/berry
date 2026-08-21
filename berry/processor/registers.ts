import type { Hash } from "../tape/hash.ts"
import type { Name } from "../tape/block.ts"

/**
 * The register file (§5): the processor's own state — NOT tape records.
 * Registers are volatile: power-on writes them from the disk, `bind`
 * re-writes them at run time, and power-off loses them the way silicon
 * loses its registers. Persistence is the disk's concern, never the
 * medium's — the tape carries content, the registers carry configuration.
 */

/** The reserved names: they configure, they never bind. The control registers
 * take a block address; `tools` takes a mask of instruction names. */
const CONTROL_REGISTERS = ["system", "model", "after"] as const

/** The reserved-name test, stated once beside the list — the
 * instructions and every projection ask through here. */
export const isControlRegister = (name: string): name is (typeof CONTROL_REGISTERS)[number] => (CONTROL_REGISTERS as readonly string[]).includes(name)

export type Registers = {
  system?: Hash
  model?: Hash
  after?: Hash
  tools?: readonly Name[]
  bindings: Map<Name, Hash>
}

/** The one register write (§7): whether it arrives at power-on or from a
 * recorded bind, a reserved name configures and any other name binds —
 * one road into the file. */
export const writeRegister = (registers: Registers, name: string, bound: Hash | null, tools?: readonly Name[]): void => {
  if (name === "tools") {
    if (tools !== undefined) registers.tools = [...tools]
    return
  }
  if (isControlRegister(name)) {
    if (bound === null) delete registers[name]
    else registers[name] = bound
    return
  }
  if (bound === null) registers.bindings.delete(name)
  else registers.bindings.set(name, bound)
}

/** The one projection of the register file as plain strings — the
 * compiler's mapped region (§8) and the endpoint's state view read the same
 * notation: the bindings as a name → address map, the control registers and the mask
 * as they stand. Absence stays absent. */
export const projectRegisters = (
  registers: Registers,
): Readonly<{
  bindings: Readonly<{ [name: string]: string }>
  control: Readonly<{ system?: string; model?: string; after?: string; tools?: readonly string[] }>
}> => ({
  bindings: Object.fromEntries([...registers.bindings].map(([name, pin]) => [name, pin as string])),
  control: {
    ...(registers.system === undefined ? {} : { system: registers.system as string }),
    ...(registers.model === undefined ? {} : { model: registers.model as string }),
    ...(registers.after === undefined ? {} : { after: registers.after as string }),
    ...(registers.tools === undefined ? {} : { tools: [...registers.tools] }),
  },
})
