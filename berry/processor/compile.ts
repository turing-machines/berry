import { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeText } from "./text.ts"
import { encodeHex } from "./hex.ts"
import type { Context, ContextMessage, MessagePart, ToolDefinition } from "./model.ts"
import { contextInvocation, line, registers, type Line, type Registers } from "./registers.ts"
import { contentEdges, invocationAt, isInvocation, isOutputContent, readEvent, requestId, type Content, type Event, type Invocation } from "./record.ts"
import { decodeJson, isJsonObject, jsonText, type Json } from "./json.ts"
import { readContextDescriptor } from "./context-descriptor.ts"
import { encodeInvocation, invocationDefinition, returnDefinition, type ToolSet } from "./invocation.ts"

const blockText = (block: Block, resultBytes: number): string => {
  const bytes = block.data()
  const shown = bytes.slice(0, resultBytes)
  let data: string
  try {
    decodeText(block)
    data = new TextDecoder("utf-8").decode(shown)
  } catch {
    data = encodeHex(shown)
  }
  const clipped = bytes.length <= resultBytes ? "" : `${data === "" ? "" : "\n"}value ${block.address} · ${bytes.length} bytes · showing 0:${shown.length}; continue with load {"from":"${block.address}","offset":${shown.length},"length":${resultBytes}}`
  const edges = block.edges.length === 0 ? "" : `${data === "" && clipped === "" ? "" : "\n"}edges {${block.edges.map((edge, index) => `${index}: ${edge}`).join(", ")}}`
  return `${data}${clipped}${edges}`
}

const contentParts = (memory: Memory, content: Content): readonly MessagePart[] => content.map((part) => {
  if (part.kind === "text") return part
  const block = memory.get(part.address)
  if (block === undefined) throw new Error(`content data does not stand: ${part.address}`)
  return { kind: "data", address: part.address.toString(), data: block.data(), mediaType: part.mediaType }
})

const jsonValue = (block: Block): Json | undefined => {
  try { return decodeJson(block.data()) } catch { return undefined }
}

export type Compiled = Readonly<{
  target: Address
  context: Context
  contexts: readonly Readonly<{ address: Address; definition: ToolDefinition }>[]
}>

type CallProjection = Readonly<{ call: Readonly<{ tool: string; args: Json }>; addresses: readonly Address[] }>

const toolCall = (memory: Memory, invocation: Invocation, contexts: Compiled["contexts"], tools: ToolSet): CallProjection => {
  const connected = tools.addressed(invocation.tool)
  if (connected !== undefined) {
    const argument = memory.get(invocation.argument)
    if (argument === undefined) throw new Error(`tool argument does not stand: ${invocation.argument}`)
    const args = connected.project(argument)
    const rendered = jsonText(args)
    return { call: { tool: connected.definition.name, args }, addresses: argument.edges.filter((edge) => rendered.includes(edge.toString())) }
  }
  const definition = contexts.find((binding) => binding.address.equals(invocation.tool))?.definition
  const block = memory.get(invocation.argument)
  if (block === undefined) throw new Error(`argument does not stand: ${invocation.argument}`)
  const argument = jsonValue(block)
  if (definition !== undefined && isJsonObject(argument)) return { call: { tool: definition.name, args: argument }, addresses: [] }
  const call = encodeInvocation(memory, invocation)
  const addressed = isJsonObject(call.args) && typeof call.args["argument"] === "string"
  return { call, addresses: addressed ? [invocation.tool, invocation.argument] : [invocation.tool] }
}

const resultProjection = (memory: Memory, result: Extract<Event, { kind: "result" }>, terminal: Address | undefined, resultBytes: number): Readonly<{ content: readonly MessagePart[]; addresses: readonly Address[] }> => {
  const block = memory.get(result.value)
  if (block === undefined) throw new Error(`tool result does not stand: ${result.value}`)
  if (terminal === undefined) {
    return { content: [{ kind: "text", text: blockText(block, resultBytes) }], addresses: block.edges }
  }
  const returned = readEvent(memory, terminal)
  const history = line(memory, terminal)
  const state = registers(memory, history)
  if (state.frame === undefined) throw new Error("context result has no frame")
  const frame = readEvent(memory, state.frame)
  if (frame.kind !== "frame" || !frame.request.equals(result.request) || frame.slot !== result.slot) throw new Error("context result does not match its frame")
  if (returned.kind !== "return" || !returned.value.equals(result.value)) {
    return { content: [{ kind: "text", text: blockText(block, resultBytes) }], addresses: block.edges }
  }
  if (returned.content.length === 0) {
    const value = jsonValue(block)
    return { content: [{ kind: "text", text: typeof value === "string" ? value : blockText(block, resultBytes) }], addresses: block.edges }
  }
  return { content: contentParts(memory, returned.content), addresses: contentEdges(returned.content) }
}

export const compile = (memory: Memory, history: Line, state: Registers, tools: ToolSet, resultBytes: number): Compiled => {
  const invoked = contextInvocation(memory, state)
  const descriptor = readContextDescriptor(memory, invoked.target)
  const systemAddress = descriptor.system
  const text = memory.get(systemAddress)
  if (text === undefined) throw new Error(`system does not stand: ${systemAddress}`)
  const system = decodeText(text)
  const names = new Set<string>()
  const contexts = descriptor.tools.map((address) => {
    const definition = readContextDescriptor(memory, address)
    const name = definition.name
    if (name === invocationDefinition.name || name === returnDefinition.name || tools.named(name) !== undefined) throw new Error(`context descriptor name collides with tool: ${name}`)
    if (names.has(name)) throw new Error(`duplicate tool name: ${name}`)
    names.add(name)
    return Object.freeze({ address, definition })
  }).sort((left, right) => left.definition.name < right.definition.name ? -1 : left.definition.name > right.definition.name ? 1 : 0)
  const base = history.findIndex(({ address }) => address.equals(state.base))
  if (base < 0) throw new Error("base is not on the selected line")
  const addresses = new Set<string>(text.edges.filter((edge) => system.includes(edge.toString())).map(String))
  addresses.add(invoked.argument.toString())
  const argument = memory.get(invoked.argument)
  if (argument === undefined) throw new Error(`argument does not stand: ${invoked.argument}`)
  const argumentJson = jsonValue(argument)
  const argumentAddress = invoked.argument.toString()
  const messages: ContextMessage[] = [{
    role: "user",
    content: [{ kind: "text", text: argumentJson === undefined ? `argument reference ${argumentAddress}` : `argument ${jsonText(argumentJson)}\nargument address ${argumentAddress}` }],
  }]
  const selected = new Map<string, Address>()
  for (let at = base + 1; at < history.length; at += 1) {
    const { address, event } = history[at] as Line[number]
    if (event.kind === "input") {
      for (const visible of contentEdges(event.content)) addresses.add(visible.toString())
      messages.push({ role: "user", content: contentParts(memory, event.content) })
    }
    if (event.kind === "rejection") {
      messages.push({ role: "user", content: [{ kind: "text", text: `generation rejected: ${event.reason}\nProduce a corrected response.` }] })
    }
    if (event.kind === "output") {
      const words = event.items.filter(isOutputContent)
      const invocations = event.items.filter(isInvocation)
      for (const visible of contentEdges(words)) addresses.add(visible.toString())
      const projected = invocations.map((item) => toolCall(memory, item, contexts, tools))
      for (const visible of projected.flatMap((held) => held.addresses)) addresses.add(visible.toString())
      const calls = projected.map(({ call }, slot) => ({ id: requestId(address, slot), ...call }))
      if (calls.length > 0) addresses.add(address.toString())
      messages.push({ role: "assistant", content: contentParts(memory, words), ...(calls.length === 0 ? {} : { calls }) })
    }
    if (event.kind === "return") {
      addresses.add(event.value.toString())
      for (const visible of contentEdges(event.content)) addresses.add(visible.toString())
      messages.push({ role: "assistant", content: contentParts(memory, event.content) })
    }
    if (event.kind === "selection") {
      const selectedHistory = line(memory, event.head)
      const selectedState = registers(memory, selectedHistory)
      if (selectedState.frame === undefined) throw new Error("selected context has no frame")
      const frame = readEvent(memory, selectedState.frame)
      if (frame.kind !== "frame") throw new Error("selected context frame is invalid")
      selected.set(requestId(frame.request, frame.slot), event.head)
    }
    if (event.kind === "result") {
      const requested = invocationAt(memory, event.request, event.slot)
      const target = memory.get(requested.tool)
      if (target === undefined) throw new Error(`invocation tool does not stand: ${requested.tool}`)
      addresses.add(event.request.toString())
      addresses.add(event.value.toString())
      const id = requestId(event.request, event.slot)
      const terminal = target.edges.length === 0 ? undefined : selected.get(id)
      if (target.edges.length !== 0 && terminal === undefined) throw new Error("context result has no selected return")
      const projection = resultProjection(memory, event, terminal, resultBytes)
      for (const address of projection.addresses) addresses.add(address.toString())
      messages.push({ role: "tool", call: requestId(event.request, event.slot), value: event.value.toString(), content: projection.content })
      selected.delete(id)
    }
  }
  const context = Object.freeze({
    request: invoked.request,
    system,
    argument: argumentAddress,
    messages: Object.freeze(messages),
    tools: Object.freeze([...contexts.map((binding) => binding.definition), ...tools.bindings.map((binding) => binding.definition), invocationDefinition, returnDefinition]),
    addresses: Object.freeze([...addresses].sort()),
  })
  return Object.freeze({ target: invoked.target, context, contexts: Object.freeze(contexts) })
}
