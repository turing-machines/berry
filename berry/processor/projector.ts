import { Address, ADDRESS_PATTERN } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { renderText } from "./text.ts"
import { BYTE_PATTERN, encodeBytes } from "./bytes.ts"
import type { Context, Message, Tool } from "./port.ts"
import { invocation, line, registers } from "./registers.ts"
import { isOperation, operationAt, readEvent, type Content, type Event, type Operation } from "./record.ts"
import type { Value } from "./value.ts"

const INSTRUCTIONS: readonly Tool[] = Object.freeze([
  {
    name: "load",
    description: "Read one visible block by its exact 64-hex address.",
    parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: ADDRESS_PATTERN } } },
  },
  {
    name: "store",
    description: "Append bytes with an explicit set of visible edge addresses.",
    parameters: { type: "object", required: ["data", "edges"], additionalProperties: false, properties: { data: { type: "string", pattern: BYTE_PATTERN }, edges: { type: "array", items: { type: "string", pattern: ADDRESS_PATTERN } } } },
  },
  {
    name: "call",
    description: "Fork one visible text block by its exact address.",
    parameters: { type: "object", required: ["system", "base"], additionalProperties: false, properties: { system: { type: "string", pattern: ADDRESS_PATTERN }, base: { anyOf: [{ enum: ["head", "base"] }, { type: "string", pattern: ADDRESS_PATTERN }] }, argument: {} } },
  },
])

const blockText = (block: Block): string => {
  return `data ${encodeBytes(block.data())}\nedges {${block.edges.map(String).join(", ")}}`
}

const contentText = (content: Content): string => content.map((part) => {
  if (part.kind === "text") return part.text
  return part.address.toString()
}).join("\n")

const contentAddresses = (content: Content): readonly Address[] => content.flatMap((part) => part.kind === "reference" ? [part.address] : [])

const operationAddresses = (item: Operation): readonly Address[] => {
  if (item.kind === "load") return [item.from]
  if (item.kind === "store") return item.edges
  return [item.system, ...(item.base instanceof Address ? [item.base] : [])]
}

const operation = (item: Operation): Readonly<{ tool: string; arguments: Value }> => {
  switch (item.kind) {
    case "load": return { tool: "load", arguments: { from: item.from.toString() } }
    case "store": return { tool: "store", arguments: { data: item.data, edges: item.edges.map(String) } }
    case "call": return { tool: "call", arguments: { system: item.system.toString(), base: item.base instanceof Address ? item.base.toString() : item.base, ...(item.argument === undefined ? {} : { argument: item.argument }) } }
  }
}

const resultText = (memory: Memory, result: Extract<Event, { kind: "result" }>): string => {
  const operation = operationAt(memory, result.request, result.slot)
  if (operation.kind === "load") {
    if (!operation.from.equals(result.value)) throw new Error("load result does not name its source")
    const block = memory.get(result.value)
    if (block === undefined) throw new Error(`load result does not stand: ${result.value}`)
    return `${blockText(block)}\n${result.value}`
  }
  if (operation.kind === "store") {
    const block = memory.get(result.value)
    if (block === undefined || encodeBytes(block.data()) !== operation.data || !Address.same(block.edges, operation.edges)) throw new Error("store result does not name its value")
    return result.value.toString()
  }
  const state = registers(memory, result.value)
  if (state.frame === undefined) throw new Error("call result has no frame")
  const frame = readEvent(memory, state.frame)
  if (frame.kind !== "frame" || !frame.request.equals(result.request) || frame.slot !== result.slot) throw new Error("call result does not match its frame")
  const output = readEvent(memory, result.value)
  if (output.kind !== "output" || output.items.some(isOperation)) throw new Error("call result is not a terminal output")
  return `${contentText(output.items as Content)}\n${result.value}`
}

export const project = (memory: Memory, head: Address): Context => {
  const state = registers(memory, head)
  const invoked = invocation(memory, state)
  const systemAddress = invoked.system
  const text = memory.get(systemAddress)
  if (text === undefined) throw new Error(`system does not stand: ${systemAddress}`)
  const system = renderText(text)
  const history = line(memory, head)
  const base = history.addresses.findIndex((address) => address.equals(state.base))
  if (base < 0) throw new Error("base is not on the selected line")
  const addresses = new Set<string>(text.edges.filter((edge) => system.includes(edge.toString())).map(String))
  const messages: Message[] = []
  for (let at = base + 1; at < history.events.length; at += 1) {
    const event = history.events[at]
    const address = history.addresses[at] as Address
    if (event === undefined) continue
    if (event.kind === "input") {
      for (const visible of contentAddresses(event.content)) addresses.add(visible.toString())
      messages.push({ role: "user", content: contentText(event.content) })
    }
    if (event.kind === "output") {
      const words = event.items.filter((item) => !isOperation(item)) as Content
      for (const visible of contentAddresses(words)) addresses.add(visible.toString())
      const operations = event.items.filter(isOperation)
      for (const item of operations) for (const visible of operationAddresses(item)) addresses.add(visible.toString())
      const calls = operations.map((item, slot) => ({ id: `${address}:${slot}`, ...operation(item) }))
      if (calls.length > 0) addresses.add(address.toString())
      messages.push({ role: "assistant", content: contentText(words), ...(calls.length === 0 ? {} : { calls }) })
    }
    if (event.kind === "result") {
      const requested = operationAt(memory, event.request, event.slot)
      addresses.add(event.request.toString())
      addresses.add(event.value.toString())
      if (requested.kind === "load") {
        const loaded = memory.get(event.value)
        if (loaded !== undefined) for (const edge of loaded.edges) addresses.add(edge.toString())
      } else if (requested.kind === "call") {
        const returned = readEvent(memory, event.value)
        if (returned.kind === "output") for (const visible of contentAddresses(returned.items.filter((item): item is Content[number] => !isOperation(item)))) addresses.add(visible.toString())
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
