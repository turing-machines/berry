import type { Address } from "../record/address.ts"
import { Block } from "../record/block.ts"
import { canonicalBytes, canonicalOrUndefined, isJsonObject, parseCanonical, type Json } from "../record/canonical.ts"
import { mismatches, schemaProblem } from "./schema.ts"

const NAME = /^[A-Za-z0-9_-]{1,64}$/
const FIELDS = new Set(["name", "description", "input", "output"])
const decoder = new TextDecoder("utf-8", { fatal: true })

export type ContractFields = Readonly<{ name: string; description: string; input?: Json; output?: Json }>

/** An argument or answer without a schema is text: a block of UTF-8 bytes with no edges. */
export const textBlock = (text: string): Block => new Block(new TextEncoder().encode(text), [])

export const readText = (block: Block): string | undefined => {
  try {
    return decoder.decode(block.data())
  } catch {
    return undefined
  }
}

/** What a caller sees of anything callable: a code tool, a routine, a model, an outgoing channel. The contract
 * is an object in the record and its address is its identity, so two bodies behind one address are candidates
 * for replacing each other. */
export class Contract {
  readonly name: string
  readonly description: string
  readonly input: Json | undefined
  readonly output: Json | undefined
  readonly block: Block

  constructor(fields: ContractFields) {
    if (typeof fields.name !== "string" || !NAME.test(fields.name)) throw new Error(`contract name ${JSON.stringify(fields.name)} is not 1 to 64 letters, digits, _ or -`)
    if (typeof fields.description !== "string" || fields.description.trim().length === 0) throw new Error(`contract ${fields.name} has no description`)
    for (const [field, schema] of [["input", fields.input], ["output", fields.output]] as const) {
      const problem = schema === undefined ? undefined : schemaProblem(schema)
      if (problem !== undefined) throw new Error(`contract ${fields.name}: ${field} ${problem}`)
    }
    this.name = fields.name
    this.description = fields.description
    this.input = fields.input
    this.output = fields.output
    const body: { [field: string]: Json } = { name: fields.name, description: fields.description }
    if (fields.input !== undefined) body["input"] = fields.input
    if (fields.output !== undefined) body["output"] = fields.output
    this.block = new Block(canonicalBytes({ contract: body }), [])
  }

  /** Reads the four fields strictly: an unknown field is refused, never ignored. */
  static fromJson(value: Json): Contract {
    if (!isJsonObject(value)) throw new Error("a contract is not an object")
    const unknown = Object.keys(value).find(field => !FIELDS.has(field))
    if (unknown !== undefined) throw new Error(`a contract has unknown field ${unknown}`)
    return new Contract({
      name: value["name"] as string,
      description: value["description"] as string,
      ...(value["input"] === undefined ? {} : { input: value["input"] }),
      ...(value["output"] === undefined ? {} : { output: value["output"] }),
    })
  }

  static decode(block: Block): Contract {
    const value = parseCanonical(block.data())
    if (!isJsonObject(value) || Object.keys(value).length !== 1 || !("contract" in value)) throw new Error(`block ${block.address} is not a contract`)
    const contract = Contract.fromJson(value["contract"]!)
    if (!contract.block.equals(block)) throw new Error(`block ${block.address} is not a contract's canonical encoding`)
    return contract
  }

  get address(): Address {
    return this.block.address
  }

  /** Why an argument breaks this contract. With `input` the argument is canonical JSON matching it; without,
   * it is text. */
  refuseArgument(argument: Block): string | undefined {
    if (this.input === undefined) return readText(argument) === undefined ? "the argument is not text" : undefined
    return refused("argument", this.input, argument)
  }

  /** Why a result breaks this contract's `output`. Without `output` any result stands. */
  refuseResult(result: Block): string | undefined {
    return this.output === undefined ? undefined : refused("result", this.output, result)
  }
}

const refused = (what: string, schema: Json, block: Block): string | undefined => {
  const value = canonicalOrUndefined(block.data())
  if (value === undefined) return `the ${what} is not canonical JSON`
  const errors = mismatches(schema, value)
  return errors.length === 0 ? undefined : `the ${what} does not match its schema: ${errors.slice(0, 8).join("; ")}`
}
