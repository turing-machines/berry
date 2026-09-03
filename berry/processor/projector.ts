import { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeCode, renderCode } from "./code.ts"
import type { Context, Message, Tool } from "./port.ts"
import { argument, line, registers, system } from "./registers.ts"
import type { Content, Operation, OutputItem } from "./record.ts"
import { decode, stringify, type Value } from "./value.ts"

export const INSTRUCTIONS: readonly Tool[] = Object.freeze([
  {
    name: "load",
    description: "Read one visible block by its exact 64-hex address.",
    parameters: { type: "object", required: ["from"], additionalProperties: false, properties: { from: { type: "string", pattern: "^[0-9a-f]{64}$" } } },
  },
  {
    name: "store",
    description: "Append one canonical value with an explicit set of visible edge addresses.",
    parameters: { type: "object", required: ["value"], additionalProperties: false, properties: { value: {}, edges: { type: "array", items: { type: "string", pattern: "^[0-9a-f]{64}$" } } } },
  },
  {
    name: "call",
    description: "Fork one visible executable block by its exact address.",
    parameters: { type: "object", required: ["system"], additionalProperties: false, properties: { system: { type: "string", pattern: "^[0-9a-f]{64}$" }, base: { anyOf: [{ enum: ["head", "base"] }, { type: "string", pattern: "^[0-9a-f]{64}$" }] }, argument: {} } },
  },
])

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")

export const blockText = (block: Block): string => {
  try { return renderCode(block) } catch {}
  let data: string
  try { data = stringify(decode(block.data())) } catch { data = hex(block.data()) }
  return `data ${data}\nedges {${block.edges.map(String).join(", ")}}`
}

const contentText = (content: Content): string => content.map((part) => {
  if (part.kind === "text") return part.text
  if (part.kind === "value") return stringify(part.value)
  return part.address.toString()
}).join("\n")

const operation = (item: Operation): Readonly<{ tool: string; arguments: Value }> => {
  switch (item.kind) {
    case "load": return { tool: "load", arguments: { from: item.from.toString() } }
    case "store": return { tool: "store", arguments: { value: item.value, edges: item.edges.map(String) } }
    case "call": return { tool: "call", arguments: { system: item.system.toString(), base: item.base instanceof Address ? item.base.toString() : item.base, ...(item.argument === undefined ? {} : { argument: item.argument }) } }
    case "world": return { tool: item.tool, arguments: item.arguments }
  }
}

const isOperation = (item: OutputItem): item is Operation => item.kind === "load" || item.kind === "store" || item.kind === "call" || item.kind === "world"

export class Projector {
  readonly #memory: Memory

  constructor(memory: Memory) {
    this.#memory = memory
  }

  compile(head: Address, world: readonly Tool[] = []): Context {
    const state = registers(this.#memory, head)
    const systemAddress = system(this.#memory, state)
    const code = this.#memory.get(systemAddress)
    if (code === undefined) throw new Error(`system does not stand: ${systemAddress}`)
    decodeCode(code)
    const history = line(this.#memory, head)
    const base = history.addresses.findIndex((address) => address.equals(state.base))
    if (base < 0) throw new Error("base is not on the selected line")
    const addresses = new Set<string>([state.head, state.base, state.tag, systemAddress, ...(state.frame === undefined ? [] : [state.frame]), ...code.edges].map(String))
    const messages: Message[] = []
    for (let at = base + 1; at < history.events.length; at += 1) {
      const event = history.events[at]
      const address = history.addresses[at] as Address
      if (event === undefined) continue
      const block = this.#memory.get(address)
      if (block !== undefined) for (const edge of block.edges) addresses.add(edge.toString())
      addresses.add(address.toString())
      if (event.kind === "input") messages.push({ address, role: "user", content: contentText(event.content) })
      if (event.kind === "output") {
        const words = event.items.filter((item) => !isOperation(item)) as Content
        const calls = event.items.filter(isOperation).map((item, slot) => ({ id: `${address}:${slot}`, ...operation(item) }))
        messages.push({ address, role: "assistant", content: contentText(words), ...(calls.length === 0 ? {} : { calls }) })
      }
      if (event.kind === "result" && event.request !== undefined && event.slot !== undefined) messages.push({ address, role: "tool", content: contentText(event.content), call: `${event.request}:${event.slot}` })
      if (event.kind === "result" && event.request === undefined) messages.push({ address, role: "user", content: contentText(event.content) })
    }
    const invocationArgument = argument(this.#memory, state)
    return Object.freeze({
      system: { address: systemAddress, text: renderCode(code) },
      ...(invocationArgument === undefined ? {} : { argument: invocationArgument }),
      messages: Object.freeze(messages),
      tools: Object.freeze([...INSTRUCTIONS, ...world]),
      addresses,
    })
  }
}
