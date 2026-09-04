import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeText } from "./text.ts"
import { encodeHex } from "./hex.ts"
import type { Context, ContextMessage, MessagePart, ToolDefinition } from "./model.ts"
import { contextInvocation, line, registers, type Line, type Registers } from "./registers.ts"
import { contentEdges, invocationAt, isInvocation, isOutputContent, readEvent, requestId, type Content, type Event, type Invocation } from "./record.ts"
import { decodeJson, isJsonObject, jsonText, type Json } from "./json.ts"
import { readContextDescriptor } from "./context-descriptor.ts"
import type { ToolSet } from "./tool.ts"

const rawCall: ToolDefinition = {
  name: "call",
  description: "Invoke one visible context descriptor with one visible argument block.",
  parameters: {
    type: "object",
    required: ["target", "argument"],
    additionalProperties: false,
    properties: {
      target: { type: "string", pattern: ADDRESS_PATTERN },
      argument: { type: "string", pattern: ADDRESS_PATTERN },
    },
  },
}

const blockText = (block: Block): string => {
  let data: string
  try { data = jsonText(decodeJson(block.data())) } catch {
    try { data = decodeText(block) } catch { data = encodeHex(block.data()) }
  }
  return `${data}\nedges {${block.edges.map(String).join(", ")}}`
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

export type ContextBinding = Readonly<{ target: Address; definition: ToolDefinition }>

const toolCall = (memory: Memory, invocation: Invocation, contexts: readonly ContextBinding[], tools: ToolSet): Readonly<{ tool: string; args: Json }> => {
  const definition = tools.addressed(invocation.tool)?.tool.definition ?? contexts.find((binding) => binding.target.equals(invocation.tool))?.definition
  const argument = argumentValue(memory, invocation.argument).json
  if (definition !== undefined && isJsonObject(argument)) return { tool: definition.name, args: argument }
  return { tool: "call", args: { target: invocation.tool.toString(), argument: invocation.argument.toString() } }
}

const resultContent = (memory: Memory, result: Extract<Event, { kind: "result" }>, invocation: Invocation, tools: ToolSet): readonly MessagePart[] => {
  if (tools.addressed(invocation.tool) !== undefined) {
    const block = memory.get(result.value)
    if (block === undefined) throw new Error(`tool result does not stand: ${result.value}`)
    return [{ kind: "text", text: blockText(block) }]
  }
  const history = line(memory, result.value)
  const state = registers(memory, history)
  if (state.frame === undefined) throw new Error("context result has no frame")
  const frame = readEvent(memory, state.frame)
  if (frame.kind !== "frame" || !frame.request.equals(result.request) || frame.slot !== result.slot) throw new Error("context result does not match its frame")
  const output = readEvent(memory, result.value)
  if (output.kind !== "output" || output.finishReason !== "stop" || output.items.some(isInvocation)) throw new Error("context result is not a terminal output")
  return contentParts(memory, output.items.filter(isOutputContent))
}

export type Compiled = Readonly<{
  target: Address
  context: Context
  contexts: readonly ContextBinding[]
}>

export const compile = (memory: Memory, history: Line, state: Registers, tools: ToolSet): Compiled => {
  const invoked = contextInvocation(memory, state)
  const descriptor = readContextDescriptor(memory, invoked.target)
  const systemAddress = descriptor.system
  const text = memory.get(systemAddress)
  if (text === undefined) throw new Error(`system does not stand: ${systemAddress}`)
  const system = decodeText(text)
  const names = new Set<string>()
  const contexts = descriptor.tools.map((address): ContextBinding => {
    const tool = readContextDescriptor(memory, address)
    const name = tool.name
    if (name === rawCall.name || tools.named(name) !== undefined) throw new Error(`context descriptor name collides with tool: ${name}`)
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
      const invocations = event.items.filter(isInvocation)
      for (const visible of contentEdges(words)) addresses.add(visible.toString())
      const calls = invocations.map((item, slot) => ({ id: requestId(address, slot), ...toolCall(memory, item, contexts, tools) }))
      if (calls.length > 0) addresses.add(address.toString())
      messages.push({ role: "assistant", content: contentParts(memory, words), ...(calls.length === 0 ? {} : { calls }) })
    }
    if (event.kind === "result") {
      const requested = invocationAt(memory, event.request, event.slot)
      addresses.add(event.request.toString())
      addresses.add(event.value.toString())
      const value = memory.get(event.value)
      if (value !== undefined) for (const edge of value.edges) addresses.add(edge.toString())
      if (tools.addressed(requested.tool) === undefined) {
        const returned = readEvent(memory, event.value)
        if (returned.kind === "output") for (const edge of contentEdges(returned.items.filter(isOutputContent))) addresses.add(edge.toString())
      }
      messages.push({ role: "tool", call: requestId(event.request, event.slot), value: event.value.toString(), content: resultContent(memory, event, requested, tools) })
    }
  }
  const context = Object.freeze({
    request: invoked.request,
    system,
    argument: argumentValue(memory, invoked.argument),
    messages: Object.freeze(messages),
    tools: Object.freeze([...contexts.map((binding) => binding.definition), ...tools.bindings.map((binding) => binding.tool.definition), rawCall]),
    addresses: Object.freeze([...addresses].sort()),
  })
  return Object.freeze({ target: invoked.target, context, contexts: Object.freeze(contexts) })
}
