import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { isByteText } from "./bytes.ts"
import type { ModelReason } from "./port.ts"
import { decode, encode, isRecord, type Value } from "./value.ts"

const same = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

type Text = Readonly<{ kind: "text"; text: string }>
export type Content = readonly (Text | Readonly<{ kind: "reference"; address: Address }>)[]

export type Operation =
  | Readonly<{ kind: "load"; from: Address }>
  | Readonly<{ kind: "store"; data: string; edges: readonly Address[] }>
  | Readonly<{ kind: "call"; system: Address; base: "head" | "base" | Address; argument?: Value }>

export type OutputItem = Text | Operation

export const isOperation = (item: OutputItem): item is Operation => item.kind === "load" || item.kind === "store" || item.kind === "call"

export type Event =
  | Readonly<{ kind: "boot"; system: Address; argument?: Value }>
  | Readonly<{ kind: "frame"; request: Address; slot: number }>
  | Readonly<{ kind: "receipt"; predecessor: Address; frame: Address }>
  | Readonly<{ kind: "input"; predecessor: Address; content: Content }>
  | Readonly<{ kind: "output"; predecessor: Address; items: readonly OutputItem[]; reason: ModelReason }>
  | Readonly<{ kind: "result"; predecessor: Address; request: Address; slot: number; value: Address }>

const operationEdges = (operation: Operation): readonly Address[] => {
  switch (operation.kind) {
    case "load": return [operation.from]
    case "store": return operation.edges
    case "call": return [operation.system, ...(operation.base instanceof Address ? [operation.base] : [])]
  }
}

const eventEdges = (event: Event): readonly Address[] => {
  let values: readonly Address[]
  switch (event.kind) {
    case "boot": values = [event.system]; break
    case "frame": values = [event.request]; break
    case "receipt": values = [event.predecessor, event.frame]; break
    case "input": values = [event.predecessor, ...event.content.flatMap((part) => part.kind === "reference" ? [part.address] : [])]; break
    case "output": values = [event.predecessor, ...event.items.flatMap((item) => item.kind === "text" ? [] : operationEdges(item))]; break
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

const operationValue = (operation: Operation, edge: (address: Address) => number): Value => {
  switch (operation.kind) {
    case "load": return { load: edge(operation.from) }
    case "store": {
      if (!isByteText(operation.data)) throw new Error("store data is not lowercase hexadecimal bytes")
      return { store: operation.data, edges: edgeSet(operation.edges).map(edge) }
    }
    case "call": return { call: edge(operation.system), base: operation.base instanceof Address ? edge(operation.base) : operation.base, ...(operation.argument === undefined ? {} : { argument: operation.argument }) }
  }
}

const validateOutput = (reason: ModelReason, items: readonly OutputItem[]): void => {
  const operations = items.some(isOperation)
  if (reason === "tool" && !operations) throw new Error("model ended for a tool without an operation")
  if (reason !== "tool" && operations) throw new Error(`model ended with ${reason} while proposing an operation`)
}

const eventValue = (event: Event, edges: readonly Address[]): Value => {
  const edge = indexer(edges)
  switch (event.kind) {
    case "boot": return { event: "boot", system: edge(event.system), ...(event.argument === undefined ? {} : { argument: event.argument }) }
    case "frame": return { event: "frame", request: edge(event.request), slot: event.slot }
    case "receipt": return { event: "receipt", predecessor: edge(event.predecessor), frame: edge(event.frame) }
    case "input": return { event: "input", predecessor: edge(event.predecessor), content: event.content.map((part) => part.kind === "text" ? { text: part.text } : { reference: edge(part.address) }) }
    case "output": {
      validateOutput(event.reason, event.items)
      return { event: "output", predecessor: edge(event.predecessor), items: event.items.map((item) => item.kind === "text" ? { text: item.text } : operationValue(item, edge)), reason: event.reason }
    }
    case "result": return { event: "result", predecessor: edge(event.predecessor), request: edge(event.request), slot: event.slot, value: edge(event.value) }
  }
}

const record = (value: Value, name: string): Readonly<Record<string, Value>> => {
  if (!isRecord(value)) throw new Error(`${name} is not a record`)
  return value
}
const natural = (value: Value | undefined, name: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${name} is not a natural number`)
  return value as number
}
const edgeAt = (edges: readonly Address[], value: Value | undefined, name: string): Address => {
  const address = edges[natural(value, name)]
  if (address === undefined) throw new Error(`${name} names no edge`)
  return address
}

const parseContent = (value: Value | undefined, edges: readonly Address[]): Content => {
  if (!Array.isArray(value)) throw new Error("content is not an array")
  return value.map((held) => {
    const part = record(held, "content part")
    if (typeof part["text"] === "string" && Object.keys(part).length === 1) return { kind: "text" as const, text: part["text"] }
    if (part["reference"] !== undefined && Object.keys(part).length === 1) return { kind: "reference" as const, address: edgeAt(edges, part["reference"], "content reference") }
    throw new Error("content part is invalid")
  })
}

const parseOperation = (value: Readonly<Record<string, Value>>, edges: readonly Address[]): Operation | undefined => {
  if (value["load"] !== undefined) return { kind: "load", from: edgeAt(edges, value["load"], "load") }
  if (isByteText(value["store"]) && Array.isArray(value["edges"])) return { kind: "store", data: value["store"], edges: value["edges"].map((held) => edgeAt(edges, held, "store edge")) }
  if (value["call"] !== undefined) {
    const held = value["base"]
    const base = held === "head" || held === "base" ? held : edgeAt(edges, held, "call base")
    return { kind: "call", system: edgeAt(edges, value["call"], "call system"), base, ...(value["argument"] === undefined ? {} : { argument: value["argument"] }) }
  }
  return undefined
}

const parseEvent = (value: Value, edges: readonly Address[]): Event => {
  const event = record(value, "event")
  const kind = event["event"]
  if (kind === "boot") return { kind, system: edgeAt(edges, event["system"], "boot system"), ...(event["argument"] === undefined ? {} : { argument: event["argument"] }) }
  if (kind === "frame") return { kind, request: edgeAt(edges, event["request"], "frame request"), slot: natural(event["slot"], "frame slot") }
  if (kind === "receipt") return { kind, predecessor: edgeAt(edges, event["predecessor"], "receipt predecessor"), frame: edgeAt(edges, event["frame"], "receipt frame") }
  if (kind === "input") return { kind, predecessor: edgeAt(edges, event["predecessor"], "input predecessor"), content: parseContent(event["content"], edges) }
  if (kind === "output" && Array.isArray(event["items"])) {
    const reason = event["reason"]
    if (reason !== "stop" && reason !== "tool" && reason !== "limit") throw new Error("output reason is invalid")
    const items = event["items"].map((held): OutputItem => {
      const item = record(held, "output item")
      const operation = parseOperation(item, edges)
      if (operation !== undefined) return operation
      if (typeof item["text"] === "string" && Object.keys(item).length === 1) return { kind: "text", text: item["text"] }
      throw new Error("output item is invalid")
    })
    validateOutput(reason, items)
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "output predecessor"), items, reason }
  }
  if (kind === "result") {
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "result predecessor"), request: edgeAt(edges, event["request"], "result request"), slot: natural(event["slot"], "result slot"), value: edgeAt(edges, event["value"], "result value") }
  }
  throw new Error("unknown event")
}

export const appendEvent = (memory: Memory, event: Event): Address => {
  const edges = eventEdges(event)
  const body = encode(eventValue(event, edges))
  return memory.append(body, edges)
}

export const readEvent = (memory: Memory, address: Address): Event => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`event does not stand: ${address}`)
  const body = block.data()
  const event = parseEvent(decode(body), block.edges)
  const expected = eventEdges(event)
  if (!Address.same(expected, block.edges)) throw new Error(`event has unused edges: ${address}`)
  if (!same(body, encode(eventValue(event, expected)))) throw new Error(`event is not canonical: ${address}`)
  return event
}

export const operationAt = (memory: Memory, request: Address, slot: number): Operation => {
  const event = readEvent(memory, request)
  if (event.kind !== "output") throw new Error("request is not an output")
  const operation = event.items.filter(isOperation)[slot]
  if (operation === undefined) throw new Error("request slot is not an operation")
  return operation
}
