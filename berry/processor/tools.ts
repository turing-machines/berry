import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeHex, encodeHex, HEX_PATTERN } from "./hex.ts"
import type { Context, ToolDefinition } from "./model.ts"
import { decodeArgument, encodeArgument, exactArguments, visibleAddress, type Tool, type ToolInvocation } from "./invocation.ts"
import type { Json } from "./json.ts"

type LoadArguments = Readonly<{ from: Address; offset: number; length: number }>

const loadArguments = (args: Readonly<Record<string, Json>>, context: Context, maxBytes: number): LoadArguments => {
  exactArguments(args, ["from"], ["offset", "length"])
  const from = visibleAddress(context, args["from"], "load.from")
  const offset = args["offset"] ?? 0
  const length = args["length"] ?? maxBytes
  if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw new Error("load.offset must be a non-negative integer")
  if (!Number.isSafeInteger(length) || (length as number) <= 0 || (length as number) > maxBytes) throw new Error(`load.length must be an integer from 1 through ${maxBytes}`)
  return { from, offset: offset as number, length: length as number }
}

class Load implements Tool {
  readonly definition: ToolDefinition
  readonly #maxBytes: number

  constructor(maxBytes: number) {
    this.#maxBytes = maxBytes
    this.definition = {
      name: "load",
      description: `Read at most ${maxBytes} bytes from one visible Block. offset defaults to 0 and length defaults to ${maxBytes}.`,
      parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: ADDRESS_PATTERN }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1, maximum: maxBytes } } },
    }
  }

  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address {
    const { from, offset, length } = loadArguments(args, context, this.#maxBytes)
    return encodeArgument(memory, { offset, length }, [from])
  }

  project(argument: Block): Readonly<Record<string, Json>> {
    if (argument.edges.length !== 1) throw new Error("load argument must have one source edge")
    const args = decodeArgument(argument, "load")
    exactArguments(args, ["offset", "length"])
    const offset = args["offset"]
    const length = args["length"]
    if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw new Error("load offset is invalid")
    if (!Number.isSafeInteger(length) || (length as number) <= 0 || (length as number) > this.#maxBytes) throw new Error("load length is invalid")
    return { from: argument.edges[0]!.toString(), offset: offset as number, length: length as number }
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const argument = memory.get(invocation.argument)
    if (argument === undefined) throw new Error("load argument does not stand")
    const args = this.project(argument)
    const sourceAddress = argument.edges[0]!
    const source = memory.get(sourceAddress)
    if (source === undefined) throw new Error("load source does not stand")
    const offset = args["offset"] as number
    const length = args["length"] as number
    const data = source.data()
    if (offset > data.length) throw new Error("load.offset exceeds source size")
    if (offset === 0 && length >= data.length) return Promise.resolve(sourceAddress)
    return Promise.resolve(memory.append(data.slice(offset, offset + length), source.edges))
  }
}

class Store implements Tool {
  readonly definition: ToolDefinition = {
    name: "store",
    description: "Store one Block. data is hexadecimal bytes; edges are its direct references ([] for a leaf), never a destination. The returned Address is derived.",
    parameters: { type: "object", required: ["data", "edges"], additionalProperties: false, properties: { data: { type: "string", pattern: HEX_PATTERN }, edges: { type: "array", items: { type: "string", pattern: ADDRESS_PATTERN } } } },
  }

  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address {
    exactArguments(args, ["data", "edges"])
    if (typeof args["data"] !== "string") throw new Error("store.data is not a string")
    const held = args["edges"]
    if (!Array.isArray(held)) throw new Error("store.edges is not an array")
    return memory.append(decodeHex(args["data"]), held.map((value) => visibleAddress(context, value, "store edge")))
  }

  project(argument: Block): Readonly<Record<string, Json>> {
    return { data: encodeHex(argument.data()), edges: argument.edges.map(String) }
  }

  execute(_memory: Memory, invocation: ToolInvocation): Promise<Address> {
    return Promise.resolve(invocation.argument)
  }
}

export const processorTools = (resultBytes: number): readonly Tool[] => Object.freeze([new Load(resultBytes), new Store()])
