import type { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import { blocksOf } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Tree } from "../memory/tree.ts"
import { ProcessorFault } from "./fault.ts"
import { Lineage } from "./lineage.ts"
import { Resolver } from "./resolver.ts"

/** THE PROCESSOR'S READING OF THE RECORD: every reading the register fold
 * and the instructions share, each naming its refusal by the processor's
 * own code — a register that names no Block, a lineage that does not
 * stand, an operand that is not visible. One spelling of each fault,
 * below every part that reads. */

export const blockAt = (memory: Memory, address: Address): Block => {
  const block = memory.get(address)
  if (block === undefined) throw new ProcessorFault("invalid_registers", `register names no Block at ${address}`)
  return block
}

export const lineageAt = (memory: Memory, graph: Graph, head: Address): Lineage => {
  try {
    return new Lineage(memory, graph, head)
  } catch (error) {
    throw new ProcessorFault("invalid_registers", error instanceof Error ? error.message : "the lineage is invalid", { cause: error })
  }
}

/** πL: the landing of an address on the line `head` selects. */
export const projectOn = (memory: Memory, graph: Graph, head: Address, address: Address): Address => {
  const projected = lineageAt(memory, graph, head).project(address)
  if (projected === undefined) throw new ProcessorFault("address_not_found", "address has no landing on the current lineage")
  return projected
}

/** One visible operand, or the address fault. */
export const operandOf = (addresses: Resolver, value: unknown): Address => {
  try {
    return addresses.operand(value)
  } catch (error) {
    throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "address is not visible", { cause: error })
  }
}

/** Every address an argument names must be visible, or the address fault. */
export const assertVisible = (addresses: Resolver, args: Json): void => {
  try {
    addresses.assertVisibleReferences(args)
  } catch (error) {
    throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "an argument names an invisible address", { cause: error })
  }
}

/** The scalar value projection over one outside reference. A singleton
 * result shell is transparent recursively; the first ordinary, plural,
 * or empty value is the fixed point. Bare load deliberately has plural
 * expansion instead (load.ts, `valuesOf`). */
export const transportedValue = (memory: Memory, address: Address): Address => {
  const block = blockAt(memory, address)
  if (block.body.kind !== "result") return address
  const carried = blocksOf(block.body.content)
  return carried.length === 1 ? transportedValue(memory, carried[0] as Address) : address
}

/** A system operand as the record spells it: a designation, or a path under
 * one — `workflow/fanout.md`, `#tree/search.md` — whose root is a recorded
 * parent and whose labels descend the immutable Tree; a page of a Tree needs
 * no host name and replays the same. */
export const recordedSystem = (memory: Memory, spelling: unknown, parents: readonly Address[]): Address | undefined => {
  if (typeof spelling !== "string") return undefined
  const whole = Resolver.recorded(spelling, parents)
  if (whole !== undefined) return whole
  for (let cut = spelling.lastIndexOf("/"); cut > 0; cut = spelling.lastIndexOf("/", cut - 1)) {
    const root = Resolver.recorded(spelling.slice(0, cut), parents)
    if (root === undefined) continue
    return Tree.at(memory, root, spelling.slice(cut + 1).split("/").filter((label) => label !== ""))
  }
  return undefined
}

/** The system operand at validation: a visible designation, or a path under a
 * visible binding descending an immutable Tree. Names the root beside the
 * selected block, since the record keeps the path behind the root's address. */
export const systemOperand = (memory: Memory, addresses: Resolver, value: unknown): Readonly<{ root: Address; system: Address }> => {
  if (typeof value !== "string" || value === "") throw new ProcessorFault("parse_failure", "call.system names one visible skill or routine: a label, a shown address, or a path under one — workflow/fanout.md")
  let located: Readonly<{ address: Address; path: readonly string[] }>
  try {
    located = addresses.locate(value)
  } catch (error) {
    throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "address is not visible", { cause: error })
  }
  const system = located.path.length === 0 ? located.address : Tree.at(memory, located.address, located.path)
  if (system === undefined) throw new ProcessorFault("address_not_found", `call.system ${value} does not stand: no such label under that Tree`)
  // THE LOADER IS A ROUTINE: the processor runs a text at an address and
  // knows no entry name; a Tree named as the system is refused with its
  // labels, and the seed's teaching says which label is the entry (an
  // entry name in the compiler would be a file format in silicon)
  const tree = Tree.of(memory.get(system))
  if (tree !== undefined) {
    const labels = tree.entries.map((entry) => entry.label)
    const listed = labels.length === 0 ? "none" : `${labels.slice(0, 24).join(", ")}${labels.length > 24 ? `, … ${labels.length - 24} more` : ""}`
    throw new ProcessorFault("parse_failure", `call.system ${value} names a Tree, not a text: name its entry as ${value}/<label> — its labels are ${listed}; the Tree then stands bound in the child's window`)
  }
  return { root: located.address, system }
}
