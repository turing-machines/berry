import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { readContextDescriptor, toolDefinition } from "./context-descriptor.ts"
import { decodeJson, encodeJson, jsonObject, type Json } from "./json.ts"
import type { Context, ToolDefinition } from "./model.ts"
import type { Invocation } from "./record.ts"

const OPERANDS = ["tool", "argument"] as const
const RETURN_OPERANDS = ["value"] as const

export const invocationDefinition: ToolDefinition = toolDefinition({
  name: "call",
  description: "Invoke one visible tool Address with any JSON value by value or a visible argument Block by Address. A canonical 64-hex string is an Address; every other JSON value is data.",
  parameters: {
    type: "object",
    required: OPERANDS,
    additionalProperties: false,
    properties: {
      tool: { type: "string", pattern: ADDRESS_PATTERN },
      argument: {},
    },
  },
}, "call definition")

export const returnDefinition: ToolDefinition = toolDefinition({
  name: "return",
  description: "Complete this computation with any JSON value by value or one visible Block by Address. A canonical 64-hex string is an Address; every other JSON value is data.",
  parameters: {
    type: "object",
    required: RETURN_OPERANDS,
    additionalProperties: false,
    properties: {
      value: {},
    },
  },
}, "return definition")

export const visibleAddress = (context: Context, value: Json | undefined, name: string): Address => {
  let address: Address
  try { address = Address.parse(typeof value === "string" ? value : "") } catch { throw new Error(`${name} is not an address`) }
  if (!context.addresses.includes(address.toString())) throw new Error(`${name} is not visible: ${address}`)
  return address
}

const addressValue = (value: Json | undefined): Address | undefined => {
  if (typeof value !== "string") return undefined
  try { return Address.parse(value) } catch { return undefined }
}

export const valueAddress = (memory: Memory, context: Context, value: Json | undefined, name: string): Address => {
  const address = addressValue(value)
  if (address !== undefined) return visibleAddress(context, value, name)
  if (value === undefined) throw new Error(`${name} is missing`)
  return memory.append(encodeJson(value), [])
}

export const decodeInvocation = (memory: Memory, context: Context, tools: ToolSet, args: Readonly<Record<string, Json>>): Invocation => {
  exactArguments(args, OPERANDS)
  const tool = visibleAddress(context, args.tool, `${invocationDefinition.name}.tool`)
  const binding = tools.addressed(tool)
  if (binding === undefined) readContextDescriptor(memory, tool)
  const supplied = args.argument
  let argument: Address
  if (addressValue(supplied) !== undefined) argument = visibleAddress(context, supplied, `${invocationDefinition.name}.argument`)
  else if (binding !== undefined) argument = binding.encode(memory, context, jsonObject(supplied, `${invocationDefinition.name}.argument`))
  else if (supplied === undefined) throw new Error(`${invocationDefinition.name}.argument is missing`)
  else argument = memory.append(encodeJson(supplied), [])
  return {
    kind: "invoke",
    tool,
    argument,
  }
}

export const decodeReturn = (memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address => {
  exactArguments(args, RETURN_OPERANDS)
  return valueAddress(memory, context, args.value, `${returnDefinition.name}.value`)
}

export const encodeInvocation = (memory: Memory, invocation: Invocation): Readonly<{ tool: string; args: Json }> => {
  const block = memory.get(invocation.argument)
  if (block === undefined) throw new Error(`argument does not stand: ${invocation.argument}`)
  let argument: Json = invocation.argument.toString()
  try {
    const value = decodeJson(block.data())
    if (block.edges.length === 0 && addressValue(value) === undefined) argument = value
  } catch {}
  return { tool: invocationDefinition.name, args: { tool: invocation.tool.toString(), argument } }
}

export type ToolInvocation = Pick<Invocation, "tool" | "argument"> & Readonly<{ request: Address; slot: number }>

export interface Tool {
  readonly definition: ToolDefinition
  encode(memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address
  project(argument: Block): Readonly<Record<string, Json>>
  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address>
}

type ToolBinding = Readonly<{
  address: Address
  definition: ToolDefinition
  encode: Tool["encode"]
  project: Tool["project"]
  execute: Tool["execute"]
}>

export class ToolSet {
  readonly bindings: readonly ToolBinding[]

  constructor(memory: Memory, tools: readonly Tool[]) {
    const names = new Set<string>()
    this.bindings = Object.freeze(tools.map((tool): ToolBinding => {
      const definition = toolDefinition({
        description: tool.definition.description,
        name: tool.definition.name,
        parameters: tool.definition.parameters,
      }, "tool definition")
      const address = memory.append(encodeJson(definition), [])
      const { name } = definition
      if (name === invocationDefinition.name || name === returnDefinition.name) throw new Error(`${name} is a processor projection`)
      if (names.has(name)) throw new Error(`duplicate tool name: ${name}`)
      names.add(name)
      return Object.freeze({
        address,
        definition,
        encode: tool.encode.bind(tool),
        project: tool.project.bind(tool),
        execute: tool.execute.bind(tool),
      })
    }))
  }

  named(name: string): ToolBinding | undefined {
    return this.bindings.find((binding) => binding.definition.name === name)
  }

  addressed(address: Address): ToolBinding | undefined {
    return this.bindings.find((binding) => binding.address.equals(address))
  }
}

export const decodeArgument = (block: Block, name: string): Readonly<Record<string, Json>> => {
  const value = decodeJson(block.data())
  return jsonObject(value, `${name} argument`)
}

export const argumentObject = (memory: Memory, address: Address, name: string): Readonly<Record<string, Json>> => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`${name} argument does not stand: ${address}`)
  return decodeArgument(block, name)
}

export const encodeArgument = (memory: Memory, args: Readonly<Record<string, Json>>, edges: readonly Address[] = []): Address => memory.append(encodeJson(args), edges)

export const exactArguments = (value: Readonly<Record<string, Json>>, required: readonly string[], optional: readonly string[] = []): void => {
  const admitted = new Set([...required, ...optional])
  for (const name of required) if (value[name] === undefined) throw new Error(`missing argument: ${name}`)
  for (const name of Object.keys(value)) if (!admitted.has(name)) throw new Error(`unknown argument: ${name}`)
}
