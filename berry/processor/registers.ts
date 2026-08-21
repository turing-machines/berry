import type { Hash } from "../tape/hash.ts"
import type { Name } from "../tape/block.ts"

/**
 * The register file (§5): the processor's own state — NOT tape records.
 * Registers are volatile: power-on writes them from the disk, `bind`
 * re-writes them at run time, and power-off loses them the way silicon
 * loses its registers. Persistence is the disk's concern, never the
 * medium's — the tape carries content, the registers carry configuration.
 *
 * Three parts, three laws: the CONTROL REGISTERS (`system`, `model`,
 * `after` — S/370 LCTL's road: each holds one block address and answers
 * name resolution), the MASK (`tools` — the PSW's system mask: instruction
 * names, narrowing only), and the BINDINGS (the translation table: free
 * names → addresses).
 */

/** The control registers: reserved names that hold a block address. The
 * mask is reserved too, but it is not a control register — it holds names,
 * never an address, and resolves nothing. */
const CONTROL_REGISTERS = ["system", "model", "after"] as const

/** The control-register test, stated once beside the list — the
 * instructions and every projection ask through here. */
export const isControlRegister = (name: string): name is (typeof CONTROL_REGISTERS)[number] => (CONTROL_REGISTERS as readonly string[]).includes(name)

export type Registers = {
  system?: Hash
  model?: Hash
  after?: Hash
  tools?: readonly Name[]
  bindings: Map<Name, Hash>
}

/** A register write, the one shape the step applies (§7): a control
 * register or a binding takes an address (null unbinds); the mask takes
 * its names. Handlers return these; power-on and the idle hook write them
 * through the same road. */
export type RegisterWrite = Readonly<{ name: string; block: Hash | null }> | Readonly<{ name: "tools"; tools: readonly Name[] }>

/** The one register write (§7): whether it arrives at power-on or from a
 * recorded bind, a reserved name configures and any other name binds —
 * one road into the file. */
export const writeRegister = (registers: Registers, write: RegisterWrite): void => {
  if ("tools" in write) {
    registers.tools = [...write.tools]
    return
  }
  const { name, block } = write
  if (isControlRegister(name)) {
    if (block === null) delete registers[name]
    else registers[name] = block
    return
  }
  if (block === null) registers.bindings.delete(name)
  else registers.bindings.set(name, block)
}

/** The one projection of the register file as plain strings — the
 * compiler's mapped region (§8) and the endpoint's state view read the same
 * notation: the bindings as a name → address map, the control registers
 * as they stand, the mask when one is set. Absence stays absent. */
export const projectRegisters = (
  registers: Registers,
): Readonly<{
  bindings: Readonly<{ [name: string]: string }>
  control: Readonly<{ system?: string; model?: string; after?: string }>
  mask?: readonly string[]
}> => ({
  bindings: Object.fromEntries([...registers.bindings].map(([name, address]) => [name, address as string])),
  control: {
    ...(registers.system === undefined ? {} : { system: registers.system as string }),
    ...(registers.model === undefined ? {} : { model: registers.model as string }),
    ...(registers.after === undefined ? {} : { after: registers.after as string }),
  },
  ...(registers.tools === undefined ? {} : { mask: [...registers.tools] }),
})
