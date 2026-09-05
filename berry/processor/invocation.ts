import { decodeJson, encodeJson, isJsonObject, jsonObject, type Json } from "../utils/json.ts"
import { boundedEditDistance } from "../utils/text.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readContextDescriptor, toolDefinition } from "./context-descriptor.ts"
import type { Context, ToolDefinition } from "./model.ts"
import type { Invocation } from "./record.ts"

const CALL_OPERANDS = ["tool", "argument"] as const
const RETURN_OPERANDS = ["value"] as const
export const REFERENCE_PREFIX = "sha256:"
export const REFERENCE_PATTERN = `^${REFERENCE_PREFIX}[0-9a-f]{64}$`

export const invocationDefinition: ToolDefinition = toolDefinition({
  name: "call",
  description: `Invoke the tool selected by a visible ${REFERENCE_PREFIX}<Address>. argument accepts any JSON value. An exact sha256:<Address> selects an existing Block; nested references derive edges. The sha256: prefix is reserved: malformed references are errors.`,
  parameters: {
    type: "object",
    required: CALL_OPERANDS,
    additionalProperties: false,
    properties: {
      tool: { type: "string", pattern: REFERENCE_PATTERN },
      argument: {},
    },
  },
}, "call definition")

export const returnDefinition: ToolDefinition = toolDefinition({
  name: "return",
  description: `Complete this computation with any JSON value. An exact sha256:<Address> selects an existing visible Block; nested references derive edges. The sha256: prefix is reserved: malformed references are errors.`,
  parameters: {
    type: "object",
    required: RETURN_OPERANDS,
    additionalProperties: false,
    properties: {
      value: {},
    },
  },
}, "return definition")

export const parseReference = (value: Json | undefined, name: string): Address => {
  if (typeof value !== "string" || !value.startsWith(REFERENCE_PREFIX)) throw new Error(`${name} is not a ${REFERENCE_PREFIX} reference`)
  try { return Address.parse(value.slice(REFERENCE_PREFIX.length)) } catch { throw new Error(`${name} is not a valid ${REFERENCE_PREFIX} reference`) }
}

export const visibleAddress = (context: Context, value: Json | undefined, name: string): Address => {
  const address = parseReference(value, name)
  if (!context.addresses.includes(address.toString())) {
    const nearby = context.addresses.filter((candidate) => boundedEditDistance(address.toString(), candidate, 2) <= 2)
    const hint = nearby.length === 1 ? ` A nearby visible reference is ${REFERENCE_PREFIX}${nearby[0]}.` : ""
    throw new Error(`${name} is not visible: ${address}.${hint} Copy the exact sha256: reference from your invocation argument or tool results. Addresses are opaque: do not guess, increment, or repair their digits. No invocation was recorded; retry with the intended visible reference.`)
  }
  return address
}

export const argumentEdge = (memory: Memory, argument: Address, value: Json | undefined, name: string): Address => {
  const address = parseReference(value, name)
  const block = memory.get(argument)
  if (block === undefined) throw new Error(`${name} argument does not stand: ${argument}`)
  if (!block.edges.some((edge) => edge.equals(address))) throw new Error(`${name} is not carried by the argument: ${address}`)
  return address
}

export const reference = (address: Address): string => `${REFERENCE_PREFIX}${address}`

/** One value notation at host, invocation, store and return boundaries. */
export const appendValue = (memory: Memory, value: Json, name = "value", check = (address: Address, path: string): void => {
  if (memory.get(address) === undefined) throw new Error(`${path} does not stand: ${address}`)
}): Address => {
  const data = encodeJson(value)
  const found: Address[] = []
  const visit = (held: Json, path: string): Address | undefined => {
    if (typeof held === "string" && held.startsWith(REFERENCE_PREFIX)) {
      const address = parseReference(held, path)
      check(address, path)
      found.push(address)
      return address
    }
    if (Array.isArray(held)) held.forEach((item, index) => visit(item, `${path}[${index}]`))
    else if (isJsonObject(held)) for (const [key, item] of Object.entries(held)) visit(item, `${path}.${key}`)
    return undefined
  }
  const selected = visit(value, name)
  return selected ?? memory.append(data, found)
}

export const materialize = (memory: Memory, context: Context, value: Json, name: string): Address =>
  appendValue(memory, value, name, (address, path) => { visibleAddress(context, reference(address), path) })

export const decodeInvocation = (memory: Memory, context: Context, tools: ToolSet, args: Readonly<Record<string, Json>>): Invocation => {
  exactArguments(args, CALL_OPERANDS)
  const tool = visibleAddress(context, args.tool, `${invocationDefinition.name}.tool`)
  if (tools.addressed(tool) === undefined) {
    try { readContextDescriptor(memory, tool) } catch (cause) {
      throw new Error(`call.tool is not callable: ${reference(tool)}. Expected a connected tool or valid ContextDescriptor. Invoke an available named tool directly when its name is known.`, { cause })
    }
  }
  const supplied = args.argument
  if (supplied === undefined) throw new Error(`${invocationDefinition.name}.argument is missing`)
  return {
    kind: "invoke",
    tool,
    argument: materialize(memory, context, supplied, `${invocationDefinition.name}.argument`),
  }
}

export const decodeReturn = (memory: Memory, context: Context, args: Readonly<Record<string, Json>>): Address => {
  exactArguments(args, RETURN_OPERANDS)
  if (args.value === undefined) throw new Error(`${returnDefinition.name}.value is missing`)
  return materialize(memory, context, args.value, `${returnDefinition.name}.value`)
}

export const encodeInvocation = (invocation: Invocation): Readonly<{ tool: string; args: Json }> => ({
  tool: invocationDefinition.name,
  args: { tool: reference(invocation.tool), argument: reference(invocation.argument) },
})

export type ToolInvocation = Pick<Invocation, "tool" | "argument"> & Readonly<{ request: Address; slot: number }>

export interface Tool {
  readonly definition: ToolDefinition
  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address>
}

type ToolBinding = Readonly<{
  address: Address
  definition: ToolDefinition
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

export const argumentObject = (memory: Memory, address: Address, name: string): Readonly<Record<string, Json>> => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`${name} argument does not stand: ${address}`)
  return jsonObject(decodeJson(block.data()), `${name} argument`)
}

export const exactArguments = (value: Readonly<Record<string, Json>>, required: readonly string[], optional: readonly string[] = []): void => {
  const admitted = new Set([...required, ...optional])
  for (const name of required) if (value[name] === undefined) throw new Error(`missing argument: ${name}`)
  for (const name of Object.keys(value)) if (!admitted.has(name)) throw new Error(`unknown argument: ${name}`)
}
