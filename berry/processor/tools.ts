import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeHex, encodeHex, HEX_PATTERN } from "./hex.ts"
import type { Context, ToolDefinition } from "./model.ts"
import { exactArguments, visibleAddress, type Tool, type ToolInvocation } from "./invocation.ts"
import type { Json } from "./json.ts"

class Load implements Tool {
  readonly definition: ToolDefinition = {
    name: "load",
    description: "Read one visible block by its exact 64-hex address.",
    parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: ADDRESS_PATTERN } } },
  }

  encode(_memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address {
    exactArguments(args, ["from"])
    return visibleAddress(context, args["from"], "load.from")
  }

  project(argument: Block): Readonly<Record<string, Json>> {
    return { from: argument.address.toString() }
  }

  execute(_memory: Memory, invocation: ToolInvocation): Promise<Address> {
    return Promise.resolve(invocation.argument)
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

export const processorTools = (): readonly Tool[] => Object.freeze([new Load(), new Store()])
