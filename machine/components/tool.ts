import type { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes, canonicalOrUndefined, isJsonObject, parseCanonical, type Json } from "../history/canonical.ts"
import { mismatches, schemaProblem } from "./schema.ts"

const NAME = /^[A-Za-z0-9_-]{1,64}$/
const FIELDS = new Set(["name", "description", "input_schema", "output_schema"])
const decoder = new TextDecoder("utf-8", { fatal: true })

export type ToolFields = Readonly<{ name: string; description: string; inputSchema?: Json; outputSchema?: Json }>

/** An argument or answer without a schema is text: a block of UTF-8 bytes with no edges. */
export const textBlock = (text: string): Block => new Block(new TextEncoder().encode(text), [])

export const readText = (block: Block): string | undefined => {
  try {
    return decoder.decode(block.data())
  } catch {
    return undefined
  }
}

/** A tool definition: what a model sees of anything it can call, whether code, a routine or a built-in (MCP
 * `Tool`, Anthropic "tool definition"). It is an object in the history and its address is the tool's identity, so
 * two bodies behind one address are candidates for replacing each other. */
export class Tool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Json | undefined
  readonly outputSchema: Json | undefined
  readonly block: Block

  constructor(fields: ToolFields) {
    if (typeof fields.name !== "string" || !NAME.test(fields.name)) throw new Error(`tool name ${JSON.stringify(fields.name)} is not 1 to 64 letters, digits, _ or -`)
    if (typeof fields.description !== "string" || fields.description.trim().length === 0) throw new Error(`tool ${fields.name} has no description`)
    for (const [field, schema] of [["input_schema", fields.inputSchema], ["output_schema", fields.outputSchema]] as const) {
      const problem = schema === undefined ? undefined : schemaProblem(schema)
      if (problem !== undefined) throw new Error(`tool ${fields.name}: ${field} ${problem}`)
    }
    this.name = fields.name
    this.description = fields.description
    this.inputSchema = fields.inputSchema
    this.outputSchema = fields.outputSchema
    const body: { [field: string]: Json } = { name: fields.name, description: fields.description }
    if (fields.inputSchema !== undefined) body["input_schema"] = fields.inputSchema
    if (fields.outputSchema !== undefined) body["output_schema"] = fields.outputSchema
    this.block = new Block(canonicalBytes({ tool: body }), [])
  }

  /** Reads the four fields strictly: an unknown field is refused, never ignored. */
  static fromJson(value: Json): Tool {
    if (!isJsonObject(value)) throw new Error("a tool definition is not an object")
    const unknown = Object.keys(value).find(field => !FIELDS.has(field))
    if (unknown !== undefined) throw new Error(`a tool definition has unknown field ${unknown}`)
    return new Tool({
      name: value["name"] as string,
      description: value["description"] as string,
      ...(value["input_schema"] === undefined ? {} : { inputSchema: value["input_schema"] }),
      ...(value["output_schema"] === undefined ? {} : { outputSchema: value["output_schema"] }),
    })
  }

  static decode(block: Block): Tool {
    const value = parseCanonical(block.data())
    if (!isJsonObject(value) || Object.keys(value).length !== 1 || !("tool" in value)) throw new Error(`block ${block.address} is not a tool definition`)
    const tool = Tool.fromJson(value["tool"]!)
    if (!tool.block.equals(block)) throw new Error(`block ${block.address} is not a tool definition's canonical encoding`)
    return tool
  }

  get address(): Address {
    return this.block.address
  }

  /** Why an argument breaks this tool's input. With an `input_schema` the argument is canonical JSON
   * matching it; without one, it is text. */
  refuseArgument(argument: Block): string | undefined {
    if (this.inputSchema === undefined) return readText(argument) === undefined ? "the argument is not text" : undefined
    return refused("argument", this.inputSchema, argument)
  }

  /** Why a result breaks this tool's `output_schema`. Without one, any result stands. */
  refuseResult(result: Block): string | undefined {
    return this.outputSchema === undefined ? undefined : refused("result", this.outputSchema, result)
  }
}

const refused = (what: string, schema: Json, block: Block): string | undefined => {
  const value = canonicalOrUndefined(block.data())
  if (value === undefined) return `the ${what} is not canonical JSON`
  const errors = mismatches(schema, value)
  return errors.length === 0 ? undefined : `the ${what} does not match its schema: ${errors.slice(0, 8).join("; ")}`
}
