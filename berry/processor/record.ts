import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { isHex } from "./hex.ts"
import type { FinishReason } from "./model.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "./json.ts"
import { mediaType } from "./media.ts"

const same = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

type Text = Readonly<{ kind: "text"; text: string }>
export type Data = Readonly<{ kind: "data"; address: Address; mediaType: string }>
export type ContentItem = Text | Data | Readonly<{ kind: "reference"; address: Address }>
export type Content = readonly ContentItem[]

export type Instruction =
  | Readonly<{ kind: "load"; from: Address }>
  | Readonly<{ kind: "store"; data: string; edges: readonly Address[] }>
  | Readonly<{ kind: "call"; target: Address; base: "head" | "base" | Address; argument?: Json }>

export type OutputItem = Text | Data | Instruction

export const isInstruction = (item: OutputItem): item is Instruction => item.kind === "load" || item.kind === "store" || item.kind === "call"
export const isOutputContent = (item: OutputItem): item is Text | Data => item.kind === "text" || item.kind === "data"

export const instructionId = (request: Address, slot: number): string => `${request}:${slot}`

export type Event =
  | Readonly<{ kind: "origin"; target: Address; argument?: Json }>
  | Readonly<{ kind: "frame"; request: Address; slot: number }>
  | Readonly<{ kind: "selection"; predecessor: Address; head: Address }>
  | Readonly<{ kind: "input"; predecessor: Address; content: Content }>
  | Readonly<{ kind: "output"; predecessor: Address; items: readonly OutputItem[]; finishReason: FinishReason }>
  | Readonly<{ kind: "result"; predecessor: Address; request: Address; slot: number; value: Address }>

export const instructionEdges = (instruction: Instruction): readonly Address[] => {
  switch (instruction.kind) {
    case "load": return [instruction.from]
    case "store": return instruction.edges
    case "call": return [instruction.target, ...(instruction.base instanceof Address ? [instruction.base] : [])]
  }
}

export const contentEdges = (content: Content): readonly Address[] => content.flatMap((part) => part.kind === "text" ? [] : [part.address])

const eventEdges = (event: Event): readonly Address[] => {
  let values: readonly Address[]
  switch (event.kind) {
    case "origin": values = [event.target]; break
    case "frame": values = [event.request]; break
    case "selection": values = [event.predecessor, event.head]; break
    case "input": values = [event.predecessor, ...contentEdges(event.content)]; break
    case "output": values = [event.predecessor, ...event.items.flatMap((item) => item.kind === "data" ? [item.address] : isInstruction(item) ? instructionEdges(item) : [])]; break
    case "result": values = [event.predecessor, event.request, event.value]; break
  }
  return edgeSet(values)
}

const indexer = (edges: readonly Address[]): ((address: Address) => number) => {
  const table = new Map(edges.map((edge, at) => [edge.toString(), at]))
  return (address) => {
    const at = table.get(address.toString())
    if (at === undefined) throw new Error(`event address is not an edge: ${address}`)
    return at
  }
}

const instructionJson = (instruction: Instruction, edge: (address: Address) => number): Json => {
  switch (instruction.kind) {
    case "load": return { load: edge(instruction.from) }
    case "store": {
      if (!isHex(instruction.data)) throw new Error("store data is not lowercase hexadecimal bytes")
      return { store: instruction.data, edges: edgeSet(instruction.edges).map(edge) }
    }
    case "call": return { call: edge(instruction.target), base: instruction.base instanceof Address ? edge(instruction.base) : instruction.base, ...(instruction.argument === undefined ? {} : { argument: instruction.argument }) }
  }
}

const contentJson = (part: ContentItem, edge: (address: Address) => number): Json => {
  if (part.kind === "text") return { text: part.text }
  if (part.kind === "reference") return { reference: edge(part.address) }
  return { data: edge(part.address), mediaType: mediaType(part.mediaType) }
}

const validateOutput = (finishReason: FinishReason, items: readonly OutputItem[]): void => {
  const instructions = items.some(isInstruction)
  if (finishReason === "tool" && !instructions) throw new Error("model finish reason tool has no instruction")
  if (finishReason !== "tool" && instructions) throw new Error(`model finish reason ${finishReason} has an instruction`)
}

const eventJson = (event: Event, edges: readonly Address[]): Json => {
  const edge = indexer(edges)
  switch (event.kind) {
    case "origin": return { event: "origin", target: edge(event.target), ...(event.argument === undefined ? {} : { argument: event.argument }) }
    case "frame": return { event: "frame", request: edge(event.request), slot: event.slot }
    case "selection": return { event: "selection", predecessor: edge(event.predecessor), head: edge(event.head) }
    case "input": return { event: "input", predecessor: edge(event.predecessor), content: event.content.map((part) => contentJson(part, edge)) }
    case "output": {
      validateOutput(event.finishReason, event.items)
      return { event: "output", predecessor: edge(event.predecessor), items: event.items.map((item) => isInstruction(item) ? instructionJson(item, edge) : contentJson(item, edge)), finishReason: event.finishReason }
    }
    case "result": return { event: "result", predecessor: edge(event.predecessor), request: edge(event.request), slot: event.slot, value: edge(event.value) }
  }
}

const jsonObject = (value: Json, name: string): Readonly<Record<string, Json>> => {
  if (!isJsonObject(value)) throw new Error(`${name} is not a JSON object`)
  return value
}
const natural = (value: Json | undefined, name: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${name} is not a natural number`)
  return value as number
}
const edgeAt = (edges: readonly Address[], value: Json | undefined, name: string): Address => {
  const address = edges[natural(value, name)]
  if (address === undefined) throw new Error(`${name} names no edge`)
  return address
}

const parseContent = (value: Json | undefined, edges: readonly Address[]): Content => {
  if (!Array.isArray(value)) throw new Error("content is not an array")
  return value.map((held) => {
    const part = jsonObject(held, "content part")
    if (typeof part["text"] === "string" && Object.keys(part).length === 1) return { kind: "text" as const, text: part["text"] }
    if (part["reference"] !== undefined && Object.keys(part).length === 1) return { kind: "reference" as const, address: edgeAt(edges, part["reference"], "content reference") }
    if (part["data"] !== undefined && typeof part["mediaType"] === "string" && Object.keys(part).length === 2) {
      return { kind: "data" as const, address: edgeAt(edges, part["data"], "content data"), mediaType: mediaType(part["mediaType"]) }
    }
    throw new Error("content part is invalid")
  })
}

const parseInstruction = (value: Readonly<Record<string, Json>>, edges: readonly Address[]): Instruction | undefined => {
  if (value["load"] !== undefined) return { kind: "load", from: edgeAt(edges, value["load"], "load") }
  if (isHex(value["store"]) && Array.isArray(value["edges"])) return { kind: "store", data: value["store"], edges: value["edges"].map((held) => edgeAt(edges, held, "store edge")) }
  if (value["call"] !== undefined) {
    const held = value["base"]
    const base = held === "head" || held === "base" ? held : edgeAt(edges, held, "call base")
    return { kind: "call", target: edgeAt(edges, value["call"], "call target"), base, ...(value["argument"] === undefined ? {} : { argument: value["argument"] }) }
  }
  return undefined
}

const parseEvent = (value: Json, edges: readonly Address[]): Event => {
  const event = jsonObject(value, "event")
  const kind = event["event"]
  if (kind === "origin") return { kind, target: edgeAt(edges, event["target"], "origin target"), ...(event["argument"] === undefined ? {} : { argument: event["argument"] }) }
  if (kind === "frame") return { kind, request: edgeAt(edges, event["request"], "frame request"), slot: natural(event["slot"], "frame slot") }
  if (kind === "selection") return { kind, predecessor: edgeAt(edges, event["predecessor"], "selection predecessor"), head: edgeAt(edges, event["head"], "selection head") }
  if (kind === "input") return { kind, predecessor: edgeAt(edges, event["predecessor"], "input predecessor"), content: parseContent(event["content"], edges) }
  if (kind === "output" && Array.isArray(event["items"])) {
    const finishReason = event["finishReason"]
    if (finishReason !== "stop" && finishReason !== "tool" && finishReason !== "limit") throw new Error("output finish reason is invalid")
    const items = event["items"].map((held): OutputItem => {
      const item = jsonObject(held, "output item")
      const instruction = parseInstruction(item, edges)
      if (instruction !== undefined) return instruction
      const content = parseContent([item], edges)[0]
      if (content !== undefined && content.kind !== "reference") return content
      throw new Error("output item is invalid")
    })
    validateOutput(finishReason, items)
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "output predecessor"), items, finishReason }
  }
  if (kind === "result") {
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "result predecessor"), request: edgeAt(edges, event["request"], "result request"), slot: natural(event["slot"], "result slot"), value: edgeAt(edges, event["value"], "result value") }
  }
  throw new Error("unknown event")
}

export const appendEvent = (memory: Memory, event: Event): Address => {
  const edges = eventEdges(event)
  const body = encodeJson(eventJson(event, edges))
  return memory.append(body, edges)
}

export const readEvent = (memory: Memory, address: Address): Event => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`event does not stand: ${address}`)
  const body = block.data()
  const event = parseEvent(decodeJson(body), block.edges)
  const expected = eventEdges(event)
  if (!Address.same(expected, block.edges)) throw new Error(`event has unused edges: ${address}`)
  if (!same(body, encodeJson(eventJson(event, expected)))) throw new Error(`event is not canonical: ${address}`)
  return event
}

export const instructionAt = (memory: Memory, request: Address, slot: number): Instruction => {
  const event = readEvent(memory, request)
  if (event.kind !== "output") throw new Error("request is not an output")
  const instruction = event.items.filter(isInstruction)[slot]
  if (instruction === undefined) throw new Error("request slot is not an instruction")
  return instruction
}
