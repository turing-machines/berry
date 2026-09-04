import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeHex, HEX_PATTERN } from "./hex.ts"
import type { Context, ToolDefinition } from "./model.ts"
import { argumentObject, encodeArgument, exactArguments, type Tool, type ToolInvocation } from "./invocation.ts"
import type { Json } from "./json.ts"

const visible = (context: Context, value: Json | undefined, name: string): Address => {
  if (typeof value !== "string") throw new Error(`${name} is not an address`)
  const address = Address.parse(value)
  if (!context.addresses.includes(value)) throw new Error(`${name} is not visible: ${address}`)
  return address
}

class Load implements Tool {
  readonly definition: ToolDefinition = {
    name: "load",
    description: "Read one visible block by its exact 64-hex address.",
    parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: ADDRESS_PATTERN } } },
  }

  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address {
    exactArguments(args, ["from"])
    return encodeArgument(memory, args, [visible(context, args["from"], "load.from")])
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, "load")
    exactArguments(args, ["from"])
    const from = Address.parse(args["from"] as string)
    const block = memory.get(invocation.argument)
    if (block === undefined || !block.edges.some((edge) => edge.equals(from))) throw new Error("load argument does not hold its source")
    if (memory.get(from) === undefined) throw new Error(`load source does not stand: ${from}`)
    return Promise.resolve(from)
  }
}

class Store implements Tool {
  readonly definition: ToolDefinition = {
    name: "store",
    description: "Append bytes with an explicit set of visible edge addresses.",
    parameters: { type: "object", required: ["data", "edges"], additionalProperties: false, properties: { data: { type: "string", pattern: HEX_PATTERN }, edges: { type: "array", items: { type: "string", pattern: ADDRESS_PATTERN } } } },
  }

  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address {
    exactArguments(args, ["data", "edges"])
    if (typeof args["data"] !== "string") throw new Error("store.data is not a string")
    const held = args["edges"]
    if (!Array.isArray(held)) throw new Error("store.edges is not an array")
    return encodeArgument(memory, args, held.map((value) => visible(context, value, "store edge")))
  }

  execute(memory: Memory, invocation: ToolInvocation): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, "store")
    exactArguments(args, ["data", "edges"])
    if (typeof args["data"] !== "string") throw new Error("store.data is not a string")
    const held = args["edges"]
    if (!Array.isArray(held) || held.some((value) => typeof value !== "string")) throw new Error("store.edges is not an address array")
    const edges = held.map((value) => Address.parse(value as string))
    const block = memory.get(invocation.argument)
    if (block === undefined || !Address.same(block.edges, edgeSet(edges))) throw new Error("store argument edges differ from its addresses")
    return Promise.resolve(memory.append(decodeHex(args["data"]), edges))
  }
}

export const processorTools = (): readonly Tool[] => Object.freeze([new Load(), new Store()])
