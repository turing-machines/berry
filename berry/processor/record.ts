import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { FinishReason } from "./model.ts"
import { decodeJson, encodeJson, jsonObject, type Json } from "./json.ts"
import { mediaType } from "./media.ts"

const same = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

type Text = Readonly<{ kind: "text"; text: string }>
export type Data = Readonly<{ kind: "data"; address: Address; mediaType: string }>
export type ContentItem = Text | Data | Readonly<{ kind: "reference"; address: Address }>
export type Content = readonly ContentItem[]

export type Invocation = Readonly<{ kind: "invoke"; tool: Address; argument: Address }>

export type OutputItem = ContentItem | Invocation

export const isInvocation = (item: OutputItem): item is Invocation => item.kind === "invoke"
export const isOutputContent = (item: OutputItem): item is ContentItem => !isInvocation(item)

export const requestId = (request: Address, slot: number): string => `${request}:${slot}`

export type Event =
  | Readonly<{ kind: "origin"; target: Address; argument: Address }>
  | Readonly<{ kind: "frame"; request: Address; slot: number }>
  | Readonly<{ kind: "selection"; predecessor: Address; head: Address }>
  | Readonly<{ kind: "input"; predecessor: Address; content: Content }>
  | Readonly<{ kind: "rejection"; predecessor: Address; reason: string }>
  | Readonly<{ kind: "output"; predecessor: Address; items: readonly OutputItem[]; finishReason: FinishReason }>
  | Readonly<{ kind: "result"; predecessor: Address; request: Address; slot: number; value: Address }>

export const contentEdges = (content: Content): readonly Address[] => content.flatMap((part) => part.kind === "text" ? [] : [part.address])

const eventEdges = (event: Event): readonly Address[] => {
  let values: readonly Address[]
  switch (event.kind) {
    case "origin": values = [event.target, event.argument]; break
    case "frame": values = [event.request]; break
    case "selection": values = [event.predecessor, event.head]; break
    case "input": values = [event.predecessor, ...contentEdges(event.content)]; break
    case "rejection": values = [event.predecessor]; break
    case "output": values = [event.predecessor, ...event.items.flatMap((item) => isInvocation(item) ? [item.tool, item.argument] : contentEdges([item]))]; break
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

const invocationJson = (invocation: Invocation, edge: (address: Address) => number): Json => ({ invoke: edge(invocation.tool), argument: edge(invocation.argument) })

const contentJson = (part: ContentItem, edge: (address: Address) => number): Json => {
  if (part.kind === "text") return { text: part.text }
  if (part.kind === "reference") return { reference: edge(part.address) }
  return { data: edge(part.address), mediaType: mediaType(part.mediaType) }
}

export const validateOutput = (finishReason: FinishReason, items: readonly OutputItem[]): void => {
  const invocations = items.some(isInvocation)
  if (finishReason === "tool" && !invocations) throw new Error("model finish reason tool has no invocation")
  if (finishReason !== "tool" && invocations) throw new Error(`model finish reason ${finishReason} has an invocation`)
}

const eventJson = (event: Event, edges: readonly Address[]): Json => {
  const edge = indexer(edges)
  switch (event.kind) {
    case "origin": return { event: "origin", target: edge(event.target), argument: edge(event.argument) }
    case "frame": return { event: "frame", request: edge(event.request), slot: event.slot }
    case "selection": return { event: "selection", predecessor: edge(event.predecessor), head: edge(event.head) }
    case "input": return { event: "input", predecessor: edge(event.predecessor), content: event.content.map((part) => contentJson(part, edge)) }
    case "rejection": return { event: "rejection", predecessor: edge(event.predecessor), reason: event.reason }
    case "output": {
      validateOutput(event.finishReason, event.items)
      return { event: "output", predecessor: edge(event.predecessor), items: event.items.map((item) => isInvocation(item) ? invocationJson(item, edge) : contentJson(item, edge)), finishReason: event.finishReason }
    }
    case "result": return { event: "result", predecessor: edge(event.predecessor), request: edge(event.request), slot: event.slot, value: edge(event.value) }
  }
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

const parseInvocation = (value: Readonly<Record<string, Json>>, edges: readonly Address[]): Invocation | undefined => value["invoke"] === undefined
  ? undefined
  : { kind: "invoke", tool: edgeAt(edges, value["invoke"], "invocation tool"), argument: edgeAt(edges, value["argument"], "invocation argument") }

const parseEvent = (value: Json, edges: readonly Address[]): Event => {
  const event = jsonObject(value, "event")
  const kind = event["event"]
  if (kind === "origin") return { kind, target: edgeAt(edges, event["target"], "origin target"), argument: edgeAt(edges, event["argument"], "origin argument") }
  if (kind === "frame") return { kind, request: edgeAt(edges, event["request"], "frame request"), slot: natural(event["slot"], "frame slot") }
  if (kind === "selection") return { kind, predecessor: edgeAt(edges, event["predecessor"], "selection predecessor"), head: edgeAt(edges, event["head"], "selection head") }
  if (kind === "input") return { kind, predecessor: edgeAt(edges, event["predecessor"], "input predecessor"), content: parseContent(event["content"], edges) }
  if (kind === "rejection" && typeof event["reason"] === "string" && Object.keys(event).length === 3) {
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "rejection predecessor"), reason: event["reason"] }
  }
  if (kind === "output" && Array.isArray(event["items"])) {
    const finishReason = event["finishReason"]
    if (finishReason !== "stop" && finishReason !== "tool" && finishReason !== "limit") throw new Error("output finish reason is invalid")
    const items = event["items"].map((held): OutputItem => {
      const item = jsonObject(held, "output item")
      const invocation = parseInvocation(item, edges)
      if (invocation !== undefined) return invocation
      const content = parseContent([item], edges)[0]
      if (content !== undefined) return content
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

export const invocationAt = (memory: Memory, request: Address, slot: number): Invocation => {
  const event = readEvent(memory, request)
  if (event.kind !== "output") throw new Error("request is not an output")
  const invocation = event.items.filter(isInvocation)[slot]
  if (invocation === undefined) throw new Error("request slot is not an invocation")
  return invocation
}
