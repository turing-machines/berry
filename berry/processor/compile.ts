import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeText } from "./text.ts"
import { encodeHex, HEX_PATTERN } from "./hex.ts"
import type { Context, ContextMessage, ToolDefinition } from "./model.ts"
import { invocation, line, registers, type Line, type Registers } from "./registers.ts"
import { instructionAt, isInstruction, readEvent, type Content, type Event, type Instruction } from "./record.ts"
import type { Json } from "./json.ts"

const INSTRUCTIONS: readonly ToolDefinition[] = Object.freeze([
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
    description: "Fork one visible text block by its exact address.",
    parameters: { type: "object", required: ["system", "base"], additionalProperties: false, properties: { system: { type: "string", pattern: ADDRESS_PATTERN }, base: { anyOf: [{ enum: ["head", "base"] }, { type: "string", pattern: ADDRESS_PATTERN }] }, argument: {} } },
  },
])

const blockText = (block: Block): string => {
  return `data ${encodeHex(block.data())}\nedges {${block.edges.map(String).join(", ")}}`
}

const contentText = (content: Content): string => content.map((part) => {
  if (part.kind === "text") return part.text
  return part.address.toString()
}).join("\n")

const contentAddresses = (content: Content): readonly Address[] => content.flatMap((part) => part.kind === "reference" ? [part.address] : [])

const instructionAddresses = (item: Instruction): readonly Address[] => {
  if (item.kind === "load") return [item.from]
  if (item.kind === "store") return item.edges
  return [item.system, ...(item.base instanceof Address ? [item.base] : [])]
}

const toolCall = (item: Instruction): Readonly<{ tool: string; arguments: Json }> => {
  switch (item.kind) {
    case "load": return { tool: "load", arguments: { from: item.from.toString() } }
    case "store": return { tool: "store", arguments: { data: item.data, edges: item.edges.map(String) } }
    case "call": return { tool: "call", arguments: { system: item.system.toString(), base: item.base instanceof Address ? item.base.toString() : item.base, ...(item.argument === undefined ? {} : { argument: item.argument }) } }
  }
}

const resultText = (memory: Memory, result: Extract<Event, { kind: "result" }>): string => {
  const instruction = instructionAt(memory, result.request, result.slot)
  if (instruction.kind === "load") {
    if (!instruction.from.equals(result.value)) throw new Error("load result does not name its source")
    const block = memory.get(result.value)
    if (block === undefined) throw new Error(`load result does not stand: ${result.value}`)
    return `${blockText(block)}\n${result.value}`
  }
  if (instruction.kind === "store") {
    const block = memory.get(result.value)
    if (block === undefined || encodeHex(block.data()) !== instruction.data || !Address.same(block.edges, instruction.edges)) throw new Error("store result does not name its value")
    return result.value.toString()
  }
  const history = line(memory, result.value)
  const state = registers(memory, history)
  if (state.frame === undefined) throw new Error("call result has no frame")
  const frame = readEvent(memory, state.frame)
  if (frame.kind !== "frame" || !frame.request.equals(result.request) || frame.slot !== result.slot) throw new Error("call result does not match its frame")
  const output = readEvent(memory, result.value)
  if (output.kind !== "output" || output.finishReason !== "stop" || output.items.some(isInstruction)) throw new Error("call result is not a terminal output")
  return `${contentText(output.items as Content)}\n${result.value}`
}

export const compile = (memory: Memory, history: Line, state: Registers): Context => {
  const invoked = invocation(memory, state)
  const systemAddress = invoked.system
  const text = memory.get(systemAddress)
  if (text === undefined) throw new Error(`system does not stand: ${systemAddress}`)
  const system = decodeText(text)
  const base = history.findIndex(({ address }) => address.equals(state.base))
  if (base < 0) throw new Error("base is not on the selected line")
  const addresses = new Set<string>(text.edges.filter((edge) => system.includes(edge.toString())).map(String))
  const messages: ContextMessage[] = []
  for (let at = base + 1; at < history.length; at += 1) {
    const { address, event } = history[at] as Line[number]
    if (event.kind === "input") {
      for (const visible of contentAddresses(event.content)) addresses.add(visible.toString())
      messages.push({ role: "user", content: contentText(event.content) })
    }
    if (event.kind === "output") {
      const words = event.items.filter((item) => !isInstruction(item))
      const instructions = event.items.filter(isInstruction)
      for (const item of instructions) for (const visible of instructionAddresses(item)) addresses.add(visible.toString())
      const calls = instructions.map((item, slot) => ({ id: `${address}:${slot}`, ...toolCall(item) }))
      if (calls.length > 0) addresses.add(address.toString())
      messages.push({ role: "assistant", content: contentText(words), ...(calls.length === 0 ? {} : { calls }) })
    }
    if (event.kind === "result") {
      const requested = instructionAt(memory, event.request, event.slot)
      addresses.add(event.request.toString())
      addresses.add(event.value.toString())
      if (requested.kind === "load") {
        const loaded = memory.get(event.value)
        if (loaded !== undefined) for (const edge of loaded.edges) addresses.add(edge.toString())
      }
      messages.push({ role: "tool", content: resultText(memory, event), call: `${event.request}:${event.slot}` })
    }
  }
  return Object.freeze({
    system,
    ...(invoked.argument === undefined ? {} : { argument: invoked.argument }),
    messages: Object.freeze(messages),
    tools: INSTRUCTIONS,
    addresses,
  })
}
