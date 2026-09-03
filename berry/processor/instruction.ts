import type { Address } from "../memory/address.ts"
import type { Block, Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import type { Resolver } from "./resolver.ts"

export type Arguments = Readonly<{ [key: string]: Json }>

/** The recorded spelling of a designation: a register word or a visible
 * designation resolves to its address, and an address spells canonically. */
export type Spelling = Readonly<{
  resolve(word: string): Address | undefined
  addressOf(address: Address): string
}>

/** THE INSTRUCTION'S FOUR FACETS — one built-in instruction's whole
 * meaning in one place, so that a change to what an instruction means
 * edits one module, never four switches:
 *  - `validate` reads the operands and faults by the processor's codes —
 *    after the schema's key check, before its shape check;
 *  - `relocate` spells the arguments as the record keeps them —
 *    designations resolved to canonical addresses;
 *  - `references` names the typed parents a recorded call carries;
 *  - `execute` lands the instruction's result content. */
export type Instruction = Readonly<{
  validate(args: Arguments, addresses: Resolver): void
  relocate(args: Arguments, spelling: Spelling): Arguments
  references(args: Json, addresses: Resolver): readonly Address[]
  execute(args: Arguments, addresses: Resolver, output: Block, page: number): Content
}>

/** One scalar operand respelled in place: a string that resolves is
 * recorded as its address; anything else stands as written. */
export const relocateOperand = (args: Record<string, Json>, name: string, spelling: Spelling): void => {
  const value = args[name]
  if (typeof value !== "string") return
  const address = spelling.resolve(value)
  if (address !== undefined) args[name] = spelling.addressOf(address)
}
