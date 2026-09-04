import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { toolDefinitionData } from "./context-descriptor.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "./json.ts"
import type { Context, ToolDefinition } from "./model.ts"
import type { Invocation } from "./record.ts"

export type ToolInvocation = Pick<Invocation, "tool" | "argument"> & Readonly<{
  request: Address
  slot: number
}>

export interface Tool {
  readonly definition: ToolDefinition
  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address
  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address>
}

export type ToolBinding = Readonly<{ address: Address; tool: Tool }>

export class ToolSet {
  readonly bindings: readonly ToolBinding[]

  constructor(memory: Memory, tools: readonly Tool[]) {
    const names = new Set<string>()
    const addresses = new Set<string>()
    this.bindings = Object.freeze(tools.map((tool): ToolBinding => {
      const { name } = tool.definition
      if (name === "call") throw new Error("call is the raw invocation projection")
      if (names.has(name)) throw new Error(`duplicate tool name: ${name}`)
      names.add(name)
      const address = memory.append(toolDefinitionData(tool.definition), [])
      if (addresses.has(address.toString())) throw new Error(`duplicate tool address: ${address}`)
      addresses.add(address.toString())
      return Object.freeze({ address, tool })
    }))
  }

  named(name: string): ToolBinding | undefined {
    return this.bindings.find((binding) => binding.tool.definition.name === name)
  }

  addressed(address: Address): ToolBinding | undefined {
    return this.bindings.find((binding) => binding.address.equals(address))
  }
}

export const argumentObject = (memory: Memory, address: Address, name: string): Readonly<Record<string, Json>> => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`${name} argument does not stand: ${address}`)
  const value = decodeJson(block.data())
  if (!isJsonObject(value)) throw new Error(`${name} argument is not an object`)
  return value
}

export const encodeArgument = (memory: Memory, args: Readonly<Record<string, Json>>, edges: readonly Address[] = []): Address => memory.append(encodeJson(args), edges)

export const exactArguments = (value: Readonly<Record<string, Json>>, required: readonly string[], optional: readonly string[] = []): void => {
  const admitted = new Set([...required, ...optional])
  for (const name of required) if (value[name] === undefined) throw new Error(`missing argument: ${name}`)
  for (const name of Object.keys(value)) if (!admitted.has(name)) throw new Error(`unknown argument: ${name}`)
}
