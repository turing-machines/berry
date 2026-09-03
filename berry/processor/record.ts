import type { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import { blocksOf } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { ProcessorFault } from "./fault.ts"
import { Lineage } from "./lineage.ts"
import type { Resolver } from "./resolver.ts"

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
