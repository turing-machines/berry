import type { Address } from "../memory/address.ts"
import type { Block, Call } from "../memory/block.ts"
import { callsOf, valueContent } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import type { Registers } from "./compile.ts"
import { ProcessorFault } from "./fault.ts"
import { frameCallOf } from "./fork.ts"
import type { Instruction } from "./instruction.ts"
import { relocateOperand } from "./instruction.ts"
import { assertVisible, blockAt, lineageAt, operandOf, projectOn } from "./record.ts"
import { Resolver } from "./resolver.ts"

/** THE REGISTER FOLD: the register file is a fold of the primary line and
 * nothing else — no compiled window, no scheduler record, no hidden
 * state. An origin is one empty parentless data Block; a declaration on
 * the line moves tag, and base when it is the first; an input or a plain
 * output moves head; an authenticated frame entry opens a frame with its
 * recorded base; a set_base receipt moves base by its recorded operand.
 * The one instruction that moves a register, set_base, is spelled here
 * beside the law it moves. */
export const deriveRegisters = (memory: Memory, graph: Graph, head: Address): Registers => {
  let registers: Registers | undefined
  for (const block of lineageAt(memory, graph, head).blocks) {
    if (registers === undefined) {
      if (block.body.kind !== "data" || block.parents.length !== 0 || block.content.length !== 0) {
        throw new ProcessorFault("invalid_registers", "a computation origin must be one empty parentless data Block")
      }
      registers = { head: block.address, base: block.address, tag: block.address }
      continue
    }

    switch (block.body.kind) {
      case "data": {
        // a declaration by shape and position: the leading record
        // names the namespace as a typed parent, or the line is invalid
        const declared = block.content[0]
        const configured = declared?.kind === "json" && CanonicalCodec.isRecord(declared.value) ? declared.value : undefined
        if (configured === undefined || Resolver.recorded(configured["namespace"], block.parents) === undefined) {
          throw new ProcessorFault("invalid_registers", "a data Block on the primary line is not a declaration")
        }
        const prior = blockAt(memory, registers.head)
        const first = prior.parents.length === 0
        registers = {
          head: block.address,
          base: first ? block.address : registers.base,
          tag: block.address,
        }
        break
      }
      case "bytes":
        throw new ProcessorFault("invalid_registers", "opaque bytes cannot enter a primary computation line")
      case "input":
        registers = { ...registers, head: block.address }
        break
      case "output": {
        const call = frameCallOf(memory, graph, block)
        registers = call === undefined
          ? { ...registers, head: block.address }
          : {
              head: block.address,
              base: recordedCallBase(memory, graph, block, call, registers),
              tag: registers.tag,
              frame: block.address,
            }
        break
      }
      case "result":
        registers = registersOfResult(memory, graph, block, registers)
        break
    }
  }
  if (registers === undefined) throw new ProcessorFault("invalid_registers", "the computation lineage is empty")
  return registers
}

const registersOfResult = (memory: Memory, graph: Graph, result: Block, prior: Registers): Registers => {
  if (result.body.kind !== "result") throw new ProcessorFault("invalid_registers", "Block is not a result")
  if (result.body.call === undefined) return { ...prior, head: result.address }
  const callBlock = blockAt(memory, result.body.call)
  if (callBlock.body.kind !== "output") throw new ProcessorFault("invalid_registers", "result does not answer an output")
  const calls = callsOf(callBlock.body.items)
  const at = result.body.at ?? 0
  const call = calls[at]
  const status = result.body.content.find((held) => held.kind === "json")
  if (call?.tool !== "set_base" || status?.kind !== "json" || !CanonicalCodec.isRecord(status.value) || status.value["ok"] !== true || !CanonicalCodec.isRecord(call.args)) {
    return { ...prior, head: result.address }
  }
  const target = Resolver.recorded(call.args["address"], graph.parents(callBlock.address))
  if (target === undefined) throw new ProcessorFault("invalid_registers", "set_base target is not recorded as a typed parent")
  return { ...prior, head: result.address, base: projectOn(memory, graph, prior.head, target) }
}

const recordedCallBase = (memory: Memory, graph: Graph, block: Block, call: Call, prior: Registers): Address => {
  if (block.body.kind !== "output" || !CanonicalCodec.isRecord(call.args)) throw new ProcessorFault("invalid_registers", "invalid call frame")
  const operand = call.args["base"]
  if (operand === "head") return block.address
  if (operand === "base") return prior.base
  const target = Resolver.recorded(operand, graph.parents(block.address))
  if (target === undefined) throw new ProcessorFault("invalid_registers", "call base is not recorded as a typed parent")
  return projectOn(memory, graph, block.address, target)
}

/** The registers an output was answered under: its primary predecessor's fold. */
export const priorRegisters = (memory: Memory, graph: Graph, output: Block): Registers => {
  if (output.body.kind !== "output") throw new ProcessorFault("invalid_registers", "Block is not an output")
  const head = graph.parents(output.address)[0]
  if (head === undefined) throw new ProcessorFault("invalid_registers", "output has no preceding head")
  return deriveRegisters(memory, graph, head)
}

/** A line halts on a terminal output, or on a completed one that requests
 * nothing while no frame is open. */
export const halted = (memory: Memory, registers: Registers): boolean => {
  const block = blockAt(memory, registers.head)
  if (block.body.kind !== "output") return false
  if (block.body.status !== "completed") return true
  return callsOf(block.body.items).length === 0 && registers.frame === undefined
}

/** SET_BASE: one visible address becomes the base — the receipt names it,
 * and the fold above moves the register when it reads that receipt. */
export const setBaseInstruction: Instruction = {
  validate: (args, addresses) => {
    assertVisible(addresses, args)
    operandOf(addresses, args["address"])
  },
  relocate: (args, spelling) => {
    const relocated: Record<string, Json> = { ...args }
    relocateOperand(relocated, "address", spelling)
    return relocated
  },
  references: (args, addresses) => addresses.references(args),
  execute: (args, addresses) => valueContent(operandOf(addresses, args["address"])),
}
