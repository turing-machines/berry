import type { Hash } from "../tape/hash.ts"
import type { Name } from "../tape/block.ts"

/**
 * The register file — the configuration space's coordinates and the ONE
 * road that writes them (§3). Every axis is one nature, one canon:
 *
 *   system    the frame header: which declaration rules          (the PSW's address)
 *   base      the frame header: the live region's boundary —     (git's range base..tip;
 *             the window IS the range base..tip                   base-and-bounds, the CDC 6600's RA)
 *   tools     the privilege mask; it moves only down              (the PSW's system mask)
 *   bindings  the globals: name → address, crossing transfers     (the translation table)
 *   model     the ALU selector                                    (the era's model id)
 *
 * The file is FLAT: the projection into the window reads one shape. It is
 * volatile by declaration — power-off loses it; persistence of a frame is
 * the upper floor's convention (an image is a record), never this
 * floor's. The processor holds exactly one file of its own — the
 * architectural state — and multiplicity is the scheduler's (PCB) above:
 * the step writes into whatever file the configuration carries, and
 * whoever composed the configuration keeps that file between cycles.
 *
 * The constraint surface lives elsewhere, one law in one place: the mask's
 * monotony is the composer's (the `mask` instruction, the upper floor's
 * entry composer) — this road only executes the write; `base` is only
 * meaningful as a chain address, and a stale one degrades softly (an
 * empty window, never a refusal); and only the step (and power-on) apply
 * writes — one writer per file.
 */
export type Registers = { system?: Hash; model?: Hash; base?: Hash; tools?: readonly Name[]; bindings: Map<Name, Hash> }

/** One write: a reserved name configures, any other name binds; `null`
 * unbinds. The mask takes a SET, never an address — its own arm. */
export type RegisterWrite = Readonly<{ name: string; block: Hash | null }> | Readonly<{ name: "tools"; tools: readonly Name[] }>

/** The control registers — each holds one address; they answer name
 * resolution beside the bindings (memory-mapped: `bind system` writes
 * the register, `load system` reads it). */
export type ControlRegister = "system" | "model" | "base"
export const CONTROL_REGISTERS: readonly ControlRegister[] = ["system", "model", "base"]
/** The mask's reserved name: not a control register (its operand is a
 * set, not an address) and never a binding. */
export const MASK = "tools"

export const isControlRegister = (name: string): name is ControlRegister => (CONTROL_REGISTERS as readonly string[]).includes(name)

/** THE ONE WRITE ROAD (PDP-11: one MOV, the address discriminates): a
 * reserved name sets a control register or the mask, any other name
 * enters the translation table. A function over the file, never a method
 * of the processor — the step writes the configuration's file with it,
 * power-on and the scheduler write their own files with it. */
export const writeRegister = (registers: Registers, write: RegisterWrite): void => {
  if ("tools" in write) {
    registers.tools = [...write.tools]
    return
  }
  const { name, block } = write
  if (name === MASK) {
    if (block !== null) throw new Error("registers: the mask takes a set, never an address — write { name: \"tools\", tools: [...] }")
    delete registers.tools
    return
  }
  if (isControlRegister(name)) {
    if (block === null) delete registers[name]
    else registers[name] = block
    return
  }
  if (block === null) registers.bindings.delete(name)
  else registers.bindings.set(name, block)
}

/** THE ONE PROJECTION of the file — the window's region and the
 * operator's eye read the same shape: the bindings as plain strings, the
 * control registers that stand, and the mask when one stands. */
export const projectRegisters = (
  registers: Registers,
): Readonly<{
  bindings: Readonly<{ [name: string]: string }>
  control: Readonly<{ system?: string; model?: string; base?: string }>
  mask?: readonly Name[]
}> => ({
  bindings: Object.fromEntries([...registers.bindings].map(([name, block]) => [name, block as string])),
  control: {
    ...(registers.system === undefined ? {} : { system: registers.system as string }),
    ...(registers.model === undefined ? {} : { model: registers.model as string }),
    ...(registers.base === undefined ? {} : { base: registers.base as string }),
  },
  ...(registers.tools === undefined ? {} : { mask: registers.tools }),
})
