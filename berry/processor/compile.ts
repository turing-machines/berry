import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeText } from "./text.ts"
import { encodeHex, HEX_PATTERN } from "./hex.ts"
import type { Context, ContextMessage, MessagePart, ToolDefinition } from "./model.ts"
import { invocation, line, registers, type Line, type Registers } from "./registers.ts"
import { contentEdges, instructionAt, instructionId, isInstruction, isOutputContent, readEvent, type Content, type Event, type Instruction } from "./record.ts"
import { decodeJson, isJsonObject, type Json } from "./json.ts"
import { readContextDescriptor } from "./context-descriptor.ts"

const instructions = (): readonly ToolDefinition[] => [
  {
    name: "load",
    description: "Read one visible block by its exact 64-hex address.",
    parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: ADDRESS_PATTERN } } },
  },
  {
    name: "store",
    description: "Append bytes with an explicit set of visible edge addresses.",
    parameters: { type: "object", required: ["data", "edges"], additionalProperties: false, properties: { data: { type: "string", pattern: HEX_PATTERN }, edges: { type: "array", items: { type: "string", pattern: ADDRESS_PATTERN } } } },
  },
  {
    name: "call",
    description: "Fork one visible context descriptor by its exact address.",
    parameters: {
      type: "object",
      required: ["target", "argument"],
      additionalProperties: false,
      properties: {
        target: { type: "string", pattern: ADDRESS_PATTERN },
        base: { anyOf: [{ enum: ["head", "base"] }, { type: "string", pattern: ADDRESS_PATTERN }] },
        argument: { type: "string", pattern: ADDRESS_PATTERN },
      },
    },
  },
]

const blockText = (block: Block): string => {
  return `data ${encodeHex(block.data())}\nedges {${block.edges.map(String).join(", ")}}`
}

const contentParts = (memory: Memory, content: Content): readonly MessagePart[] => content.map((part) => {
  if (part.kind === "text") return part
  if (part.kind === "reference") return { kind: "text", text: part.address.toString() }
  const block = memory.get(part.address)
  if (block === undefined) throw new Error(`content data does not stand: ${part.address}`)
  return { kind: "data", address: part.address.toString(), data: block.data(), mediaType: part.mediaType }
})

const argumentValue = (memory: Memory, argument: Address) => {
  const block = memory.get(argument)
  if (block === undefined) throw new Error(`argument does not stand: ${argument}`)
  try {
    return { address: argument.toString(), json: decodeJson(block.data()) }
  } catch {
    return { address: argument.toString() }
  }
}

export type ToolBinding = Readonly<{ target: Address; definition: ToolDefinition }>

const toolCall = (memory: Memory, item: Instruction, bindings: readonly ToolBinding[]): Readonly<{ tool: string; args: Json }> => {
  switch (item.kind) {
    case "load": return { tool: "load", args: { from: item.from.toString() } }
    case "store": return { tool: "store", args: { data: item.data, edges: item.edges.map(String) } }
    case "call": {
      const name = bindings.find((binding) => binding.target.equals(item.target))?.definition.name
      const argument = argumentValue(memory, item.argument).json
      if (name !== undefined && item.base === "head" && isJsonObject(argument)) return { tool: name, args: argument }
      return { tool: "call", args: { target: item.target.toString(), base: item.base instanceof Address ? item.base.toString() : item.base, argument: item.argument.toString() } }
    }
  }
}

const resultContent = (memory: Memory, result: Extract<Event, { kind: "result" }>, instruction: Instruction): readonly MessagePart[] => {
  if (instruction.kind === "load") {
    if (!instruction.from.equals(result.value)) throw new Error("load result does not name its source")
    const block = memory.get(result.value)
    if (block === undefined) throw new Error(`load result does not stand: ${result.value}`)
    return [{ kind: "text", text: blockText(block) }]
  }
  if (instruction.kind === "store") {
    const block = memory.get(result.value)
    if (block === undefined || encodeHex(block.data()) !== instruction.data || !Address.same(block.edges, instruction.edges)) throw new Error("store result does not name its value")
    return [{ kind: "text", text: result.value.toString() }]
  }
  const history = line(memory, result.value)
  const state = registers(memory, history)
  if (state.frame === undefined) throw new Error("call result has no frame")
  const frame = readEvent(memory, state.frame)
  if (frame.kind !== "frame" || !frame.request.equals(result.request) || frame.slot !== result.slot) throw new Error("call result does not match its frame")
  const output = readEvent(memory, result.value)
  if (output.kind !== "output" || output.finishReason !== "stop" || output.items.some(isInstruction)) throw new Error("call result is not a terminal output")
  return contentParts(memory, output.items.filter(isOutputContent))
}

export type Compiled = Readonly<{
  target: Address
  context: Context
  bindings: readonly ToolBinding[]
}>

export const compile = (memory: Memory, history: Line, state: Registers): Compiled => {
  const invoked = invocation(memory, state)
  const descriptor = readContextDescriptor(memory, invoked.target)
  const systemAddress = descriptor.system
  const text = memory.get(systemAddress)
  if (text === undefined) throw new Error(`system does not stand: ${systemAddress}`)
  const system = decodeText(text)
  const processorInstructions = instructions()
  const names = new Set<string>()
  const bindings = descriptor.tools.map((address): ToolBinding => {
    const tool = readContextDescriptor(memory, address)
    const name = tool.name
    if (processorInstructions.some((instruction) => instruction.name === name)) throw new Error(`context descriptor name collides with instruction: ${name}`)
    if (names.has(name)) throw new Error(`duplicate tool name: ${name}`)
    names.add(name)
    return { target: address, definition: { name, description: tool.description, parameters: tool.parameters } }
  }).sort((left, right) => left.definition.name < right.definition.name ? -1 : left.definition.name > right.definition.name ? 1 : 0)
  const base = history.findIndex(({ address }) => address.equals(state.base))
  if (base < 0) throw new Error("base is not on the selected line")
  const addresses = new Set<string>(text.edges.filter((edge) => system.includes(edge.toString())).map(String))
  addresses.add(invoked.argument.toString())
  const messages: ContextMessage[] = []
  for (let at = base + 1; at < history.length; at += 1) {
    const { address, event } = history[at] as Line[number]
    if (event.kind === "input") {
      for (const visible of contentEdges(event.content)) addresses.add(visible.toString())
      messages.push({ role: "user", content: contentParts(memory, event.content) })
    }
    if (event.kind === "output") {
      const words = event.items.filter(isOutputContent)
      const instructions = event.items.filter(isInstruction)
      for (const visible of contentEdges(words)) addresses.add(visible.toString())
      const calls = instructions.map((item, slot) => ({ id: instructionId(address, slot), ...toolCall(memory, item, bindings) }))
      if (calls.length > 0) addresses.add(address.toString())
      messages.push({ role: "assistant", content: contentParts(memory, words), ...(calls.length === 0 ? {} : { calls }) })
    }
    if (event.kind === "result") {
      const requested = instructionAt(memory, event.request, event.slot)
      addresses.add(event.request.toString())
      addresses.add(event.value.toString())
      if (requested.kind === "load") {
        const loaded = memory.get(event.value)
        if (loaded !== undefined) for (const edge of loaded.edges) addresses.add(edge.toString())
      }
      if (requested.kind === "call") {
        const returned = readEvent(memory, event.value)
        if (returned.kind === "output") for (const edge of contentEdges(returned.items.filter(isOutputContent))) addresses.add(edge.toString())
      }
      messages.push({ role: "tool", call: instructionId(event.request, event.slot), value: event.value.toString(), content: resultContent(memory, event, requested) })
    }
  }
  const context = Object.freeze({
    request: invoked.request,
    system,
    argument: argumentValue(memory, invoked.argument),
    messages: Object.freeze(messages),
    tools: Object.freeze([...bindings.map((binding) => binding.definition), ...processorInstructions]),
    addresses: Object.freeze([...addresses].sort()),
  })
  return Object.freeze({ target: invoked.target, context, bindings: Object.freeze(bindings) })
}
