import { decodeUtf8 } from "../utils/utf8.ts"
import { equalBytes } from "../utils/bytes.ts"
import { decodeJson, decodeJsonText, encodeJson, jsonObject, jsonText, type Json, isJsonObject } from "../utils/json.ts"
import { mediaType } from "../utils/media.ts"
import { Address } from "../memory/address.ts"
import { parseReference, reference, textReferences } from "./references.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { Block } from "../memory/block.ts"
import type { Usage } from "../model.ts"
import { REASONING_WALL_REASON, REASONING_WALL_CAUSE } from "../model.ts"
import { fileName } from "../utils/file-name.ts"


type Text = Readonly<{ kind: "text"; text: string }>
export type Data = Readonly<{ kind: "data"; address: Address; mediaType: string; name?: string }>
export type ContentItem = Text | Data
export type Content = readonly ContentItem[]

export type Invocation = Readonly<{ kind: "invoke"; tool: Address; argument: Address }>

export type OutputItem = ContentItem | Invocation

export const isInvocation = (item: OutputItem): item is Invocation => item.kind === "invoke"
export const isOutputContent = (item: OutputItem): item is ContentItem => !isInvocation(item)

export const requestId = (request: Address, slot: number): string => `${request}:${slot}`

/** Attribution is supplied by the admitting host, never inferred from payload text.
 * The actor is identified within the source; neither spelling grants authority. */
export type InputOrigin = Readonly<{ via: string; from?: string }>
/** The clock of the person who typed an input, as their client knew it: minutes east of UTC and, when the client
 * names one, the IANA zone. The machine's own clock is UTC, and an instant alone says nothing of the hour a person
 * lives in (phone tape 2026-09-19T22:54–23:11Z: a person at UTC+3 was told "the timer is set for 23:08:52 UTC").
 * The admitting host reads it from the client and bounds it; the record keeps it as an admitted fact of the input. */
export type PersonClock = Readonly<{ offset: number; zone?: string }>
/** unconfirmed: on the machine's delivery of an ending, the conditions its session's declared check still missed
 * when the bound admitted it, so the line that reads the ending never takes it for a confirmed one. */
export type InputOptions = Readonly<{ source?: "machine"; origin?: InputOrigin; wake?: false; clock?: PersonClock; inputId?: string; unconfirmed?: readonly string[] }>

/** Offsets in use run from UTC−12:00 to UTC+14:00; a zone is an IANA name, by its spelling alone here: whether the
 * name is a zone anybody keeps is nothing the record needs, since the offset is what the local time is told from. */
export const personClock = (value: unknown): PersonClock => {
  if (!isJsonObject(value) || Object.keys(value).some(key => key !== "offset" && key !== "zone")) throw new Error("invalid input clock")
  const { offset, zone } = value
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < -720 || offset > 840) throw new Error("invalid input clock: offset is whole minutes east of UTC, from -720 to 840")
  if (zone !== undefined && (typeof zone !== "string" || zone.length > 64 || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(zone))) throw new Error("invalid input clock: zone is an IANA time zone name")
  return { offset, ...(zone === undefined ? {} : { zone }) }
}

export const inputOptions = (value: InputOptions): InputOptions => {
  if (value.inputId !== undefined && (typeof value.inputId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.inputId))) throw new Error("invalid input identity")
  if (value.source !== undefined && value.source !== "machine") throw new Error("invalid input authorship")
  if (value.wake !== undefined && value.wake !== false) throw new Error("input wake must be false or absent")
  const unconfirmed = value.unconfirmed
  if (unconfirmed !== undefined && (value.source !== "machine" || !Array.isArray(unconfirmed) || unconfirmed.length === 0 || unconfirmed.length > 16
    || unconfirmed.some(name => typeof name !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(name)))) throw new Error("invalid input unconfirmed: the machine's delivery names 1 to 16 condition names")
  const origin = value.origin
  if (origin !== undefined && (!isJsonObject(origin) || typeof origin.via !== "string" || !origin.via.trim()
    || (origin.from !== undefined && (typeof origin.from !== "string" || !origin.from.trim()))
    || Object.keys(origin).some(key => key !== "via" && key !== "from"))) throw new Error("invalid input origin")
  return {
    ...(value.inputId === undefined ? {} : { inputId: value.inputId }),
    ...(value.source === undefined ? {} : { source: value.source }),
    ...(origin === undefined ? {} : { origin: { via: origin.via, ...(origin.from === undefined ? {} : { from: origin.from }) } }),
    ...(value.wake === undefined ? {} : { wake: value.wake }),
    ...(value.clock === undefined ? {} : { clock: personClock(value.clock) }),
    ...(unconfirmed === undefined ? {} : { unconfirmed: [...unconfirmed] }),
  }
}

/** Arrival and activation are independent. Results keep their own settlement law. */
export const wakesInput = (event: Event): boolean => event.kind === "input" && event.wake !== false

export type Event =
  | Readonly<{ kind: "origin"; target: Address; argument: Address; parent?: Address }>
  | Readonly<{ kind: "session"; predecessor: Address; head: Address }>
  | Readonly<{ kind: "frame"; request: Address; slot: number }>
  | Readonly<{ kind: "selection"; predecessor: Address; head: Address }>
  | (Readonly<{ kind: "input"; predecessor: Address; content: Content; contentAddress?: Address }> & InputOptions)
  | Readonly<{ kind: "observation"; predecessor: Address; value: Address }>
  | Readonly<{ kind: "base"; predecessor: Address; value: Address }>
  /** A fold of the window's projection: the named results stand in the window as their first `head` characters and
   * their address from here on, the record keeping every byte; `by` names the mechanism that decided (data, so a
   * replay reads the cause), never the rule's spelling of the day. */
  | Readonly<{ kind: "fold"; predecessor: Address; entries: readonly Readonly<{ request: Address; slot: number; head: number }>[]; by: string }>
  | Readonly<{ kind: "context"; predecessor: Address; target: Address }>
  | Readonly<{ kind: "control"; predecessor: Address; path: readonly string[] | null; at: Address; request?: Address }>
  /** the cut rests: a rejected generation's words that streamed before a cut stand as data at value, never as a decision. */
  | Readonly<{ kind: "rejection"; predecessor: Address; reason: string; cause?: string; value?: Address; usage?: Usage }>
  /** limit: the words of a cut that ended the generation after these items were complete, so the calls are made and the loss is named. */
  | Readonly<{ kind: "output"; predecessor: Address; items: readonly OutputItem[]; contentAddress?: Address; continuation?: Data; source?: "machine"; usage?: Usage; limit?: string; draft?: Address; awaitInput?: true }>
  /** A return's notes: the words a structured return was said with, before the value, kept as data beside it.
   * unconfirmed: what the machine's door could not confirm of the words it admitted, kept for the ending to say. */
  | Readonly<{ kind: "return"; predecessor: Address; value: Address; continuation?: Data; usage?: Usage; source?: "machine"; notes?: Address; unconfirmed?: readonly string[] }>
  | Readonly<{ kind: "result"; predecessor: Address; request: Address; slot: number; value: Address }>

export const contentEdges = (content: Content): readonly Address[] => content.flatMap((part) => part.kind === "text" ? [] : [part.address])

const eventEdges = (event: Event): readonly Address[] => {
  let values: readonly Address[]
  switch (event.kind) {
    case "origin": values = [event.target, event.argument, ...(event.parent === undefined ? [] : [event.parent])]; break
    case "frame": values = [event.request]; break
    case "session":
    case "selection": values = [event.predecessor, event.head]; break
    case "input": values = [event.predecessor, ...(event.contentAddress === undefined ? contentEdges(event.content) : [event.contentAddress])]; break
    case "observation": values = [event.predecessor, event.value]; break
    case "base": values = [event.predecessor, event.value]; break
    case "fold": values = [event.predecessor, ...event.entries.map((entry) => entry.request)]; break
    case "context": values = [event.predecessor, event.target]; break
    case "control": values = [event.predecessor, event.at, ...(event.request === undefined ? [] : [event.request])]; break
    case "rejection": values = event.value === undefined ? [event.predecessor] : [event.predecessor, event.value]; break
    case "output": values = [event.predecessor, ...(event.contentAddress === undefined ? [] : [event.contentAddress]), ...event.items.flatMap((item) => isInvocation(item) ? [item.tool, item.argument] : event.contentAddress === undefined ? contentEdges([item]) : [])]; break
    case "return": values = event.notes === undefined ? [event.predecessor, event.value] : [event.predecessor, event.value, event.notes]; break
    case "result": values = [event.predecessor, event.request, event.value]; break
  }
  if ((event.kind === "output" || event.kind === "return") && event.continuation !== undefined) values = [...values, event.continuation.address]
  if (event.kind === "output" && event.draft !== undefined) values = [...values, event.draft]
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
  return { data: edge(part.address), mediaType: mediaType(part.mediaType), ...(part.name === undefined ? {} : { name: fileName(part.name) }) }
}

const eventJson = (event: Event, edges: readonly Address[]): Json => {
  const edge = indexer(edges)
  const continuation = (event.kind === "output" || event.kind === "return") && event.continuation !== undefined
    ? { continuation: contentJson(event.continuation, edge) } : {}
  const usage = (event.kind === "output" || event.kind === "return" || event.kind === "rejection") && event.usage !== undefined ? { usage: { input: event.usage.input, output: event.usage.output, ...(event.usage.cached === undefined ? {} : { cached: event.usage.cached }), ...(event.usage.reasoning === undefined ? {} : { reasoning: event.usage.reasoning }), ...(event.usage.model === undefined ? {} : { model: event.usage.model }) } } : {}
  switch (event.kind) {
    case "origin": return { event: "origin", target: edge(event.target), argument: edge(event.argument), ...(event.parent === undefined ? {} : { parent: edge(event.parent) }) }
    case "frame": return { event: "frame", request: edge(event.request), slot: event.slot }
    case "session":
    case "selection": return { event: event.kind, predecessor: edge(event.predecessor), head: edge(event.head) }
    case "input": return { event: "input", predecessor: edge(event.predecessor), content: event.contentAddress === undefined ? event.content.map((part) => contentJson(part, edge)) : edge(event.contentAddress), ...inputOptions(event) }
    case "observation": return { event: "observation", predecessor: edge(event.predecessor), value: edge(event.value) }
    case "base": return { event: "base", predecessor: edge(event.predecessor), value: edge(event.value) }
    case "fold": return { event: "fold", predecessor: edge(event.predecessor), entries: event.entries.map((entry) => ({ request: edge(entry.request), slot: entry.slot, head: entry.head })), by: event.by }
    case "context": return { event: "context", predecessor: edge(event.predecessor), target: edge(event.target) }
    case "control": return { event: "control", predecessor: edge(event.predecessor), path: event.path, at: edge(event.at), ...(event.request === undefined ? {} : { request: edge(event.request) }) }
    case "rejection": return { event: "rejection", predecessor: edge(event.predecessor), reason: event.reason, ...(event.cause === undefined ? {} : { cause: event.cause }), ...(event.value === undefined ? {} : { value: edge(event.value) }), ...usage }
    case "output": {
      let part = 0
      return { event: "output", predecessor: edge(event.predecessor), ...(event.contentAddress === undefined ? {} : { content: edge(event.contentAddress) }), items: event.items.map((item) => isInvocation(item) ? invocationJson(item, edge) : event.contentAddress === undefined ? contentJson(item, edge) : { content: part++ }), ...continuation, ...usage, ...(event.limit === undefined ? {} : { limit: event.limit }), ...(event.draft === undefined ? {} : { draft: edge(event.draft) }), ...(event.source === undefined ? {} : { source: event.source }), ...(event.awaitInput === undefined ? {} : { awaitInput: event.awaitInput }) }
    }
    case "return": return { event: "return", predecessor: edge(event.predecessor), value: edge(event.value), ...continuation, ...usage, ...(event.source === undefined ? {} : { source: event.source }), ...(event.notes === undefined ? {} : { notes: edge(event.notes) }), ...(event.unconfirmed === undefined ? {} : { unconfirmed: [...event.unconfirmed] }) }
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
    if (part["data"] !== undefined && typeof part["mediaType"] === "string" && (Object.keys(part).length === 2 || (Object.keys(part).length === 3 && typeof part["name"] === "string"))) {
      return { kind: "data" as const, address: edgeAt(edges, part["data"], "content data"), mediaType: mediaType(part["mediaType"]), ...(part["name"] === undefined ? {} : { name: fileName(part["name"]) }) }
    }
    throw new Error("content part is invalid")
  })
}

const parseInvocation = (value: Readonly<Record<string, Json>>, edges: readonly Address[]): Invocation | undefined => value["invoke"] === undefined
  ? undefined
  : { kind: "invoke", tool: edgeAt(edges, value["invoke"], "invocation tool"), argument: edgeAt(edges, value["argument"], "invocation argument") }

/** The provider's token count rides the event that consumed it; absent for machine-authored outputs and older records. */
const parseUsage = (value: Json | undefined): Readonly<{ usage?: Usage }> => {
  if (value === undefined) return {}
  const held = jsonObject(value, "usage")
  const input = held["input"], output = held["output"]
  if (!Number.isSafeInteger(input) || (input as number) < 0 || !Number.isSafeInteger(output) || (output as number) < 0) throw new Error("usage must carry non-negative integer input and output")
  const detail = (key: "cached" | "reasoning"): Readonly<Partial<Record<typeof key, number>>> => {
    const value = held[key]
    if (value === undefined) return {}
    if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`usage.${key} must be a non-negative integer`)
    return { [key]: value as number }
  }
  const model = held["model"]
  if (model !== undefined && (typeof model !== "string" || model === "" || model.length > 256)) throw new Error("usage.model must be the wire id of the model")
  return { usage: { input: input as number, output: output as number, ...detail("cached"), ...detail("reasoning"), ...(model === undefined ? {} : { model: model as string }) } }
}

const parseContinuation = (value: Json | undefined, edges: readonly Address[]): Readonly<{ continuation?: Data }> => {
  if (value === undefined) return {}
  const part = parseContent([value], edges)[0]
  if (part?.kind !== "data") throw new Error("continuation is not addressed data")
  return { continuation: part }
}

const parseEvent = (value: Json, edges: readonly Address[], get: (address: Address) => Block | undefined): Event => {
  const event = jsonObject(value, "event")
  const kind = event["event"]
  const source = (kind === "input" || kind === "return") && event["source"] !== undefined ? (() => {
    if (event["source"] !== "machine" || (kind === "return" && (event["continuation"] !== undefined || event["usage"] !== undefined || event["notes"] !== undefined || event["unconfirmed"] !== undefined))) throw new Error("invalid machine event authorship")
    return { source: "machine" as const }
  })() : {}
  const heldContent = (value: Json): Readonly<{ contentAddress: Address; content: Content }> => {
    const contentAddress = edgeAt(edges, value, "event content")
    const block = get(contentAddress)
    if (block === undefined) throw new Error(`event content does not stand: ${contentAddress}`)
    return { contentAddress, content: decodeContent(block) }
  }
  if (kind === "origin") return { kind, target: edgeAt(edges, event["target"], "origin target"), argument: edgeAt(edges, event["argument"], "origin argument"), ...(event["parent"] === undefined ? {} : { parent: edgeAt(edges, event["parent"], "origin parent") }) }
  if (kind === "frame") return { kind, request: edgeAt(edges, event["request"], "frame request"), slot: natural(event["slot"], "frame slot") }
  if (kind === "selection" || kind === "session") return { kind, predecessor: edgeAt(edges, event["predecessor"], "selection predecessor"), head: edgeAt(edges, event["head"], "selection head") }
  if (kind === "input") return { kind, predecessor: edgeAt(edges, event["predecessor"], "input predecessor"), ...(typeof event["content"] === "number" ? heldContent(event["content"]) : { content: parseContent(event["content"], edges) }), ...inputOptions({ ...source,
    ...(event["inputId"] === undefined ? {} : { inputId: event["inputId"] as string }),
    ...(event["origin"] === undefined ? {} : { origin: event["origin"] as InputOrigin }),
    ...(event["wake"] === undefined ? {} : { wake: event["wake"] as false }),
    ...(event["clock"] === undefined ? {} : { clock: event["clock"] as PersonClock }),
    ...(event["unconfirmed"] === undefined ? {} : { unconfirmed: event["unconfirmed"] as readonly string[] }),
  }) }
  if (kind === "observation") return { kind, predecessor: edgeAt(edges, event["predecessor"], "observation predecessor"), value: edgeAt(edges, event["value"], "observation value") }
  if (kind === "base") return { kind, predecessor: edgeAt(edges, event["predecessor"], "base predecessor"), value: edgeAt(edges, event["value"], "base value") }
  if (kind === "fold" && Array.isArray(event["entries"]) && typeof event["by"] === "string" && event["by"] !== "") {
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "fold predecessor"), by: event["by"], entries: Object.freeze(event["entries"].map((value) => {
      const entry = jsonObject(value, "fold entry")
      return Object.freeze({ request: edgeAt(edges, entry["request"], "fold request"), slot: natural(entry["slot"], "fold slot"), head: natural(entry["head"], "fold head") })
    })) }
  }
  if (kind === "context") return { kind, predecessor: edgeAt(edges, event["predecessor"], "context predecessor"), target: edgeAt(edges, event["target"], "context target") }
  if (kind === "control" && (event["path"] === null || (Array.isArray(event["path"]) && event["path"].length <= 64 && event["path"].every(key => typeof key === "string")))) return { kind, predecessor: edgeAt(edges, event["predecessor"], "control predecessor"), path: event["path"] as readonly string[] | null, at: edgeAt(edges, event["at"], "control snapshot"), ...(event["request"] === undefined ? {} : { request: edgeAt(edges, event["request"], "control request") }) }
  if (kind === "rejection" && typeof event["reason"] === "string") {
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "rejection predecessor"), reason: event["reason"], ...(typeof event["cause"] === "string" ? { cause: event["cause"] } : {}), ...(event["value"] === undefined ? {} : { value: edgeAt(edges, event["value"], "rejection value") }), ...parseUsage(event["usage"]) }
  }
  if (kind === "output" && Array.isArray(event["items"])) {
    const held = event["content"] === undefined ? undefined : heldContent(event["content"])
    let part = 0
    const items = event["items"].map((value): OutputItem => {
      const item = jsonObject(value, "output item")
      const invocation = parseInvocation(item, edges)
      if (invocation !== undefined) return invocation
      if (item["content"] !== undefined) {
        if (natural(item["content"], "output content part") !== part++) throw new Error("output content parts are not in order")
        const value = held?.content[part - 1]
        if (value === undefined || Object.keys(item).length !== 1) throw new Error("output content part is invalid")
        return value
      }
      const content = parseContent([item], edges)[0]
      if (content !== undefined) return content
      throw new Error("output item is invalid")
    })
    if (held !== undefined && (part === 0 || part !== held.content.length)) throw new Error("output has unused content")
    if (event["draft"] !== undefined && (typeof event["limit"] !== "string" || !items.some(isInvocation) || event["source"] !== undefined)) throw new Error("output draft requires a cut model call batch")
    if (event["source"] !== undefined && (event["source"] !== "machine" || items.length === 0 || !items.every(isInvocation) || event["continuation"] !== undefined)) throw new Error("machine output must contain invocations only")
    if (event["awaitInput"] !== undefined && (event["awaitInput"] !== true || items.some(isInvocation) || event["source"] !== undefined || event["limit"] !== undefined || event["draft"] !== undefined)) throw new Error("waiting output cannot contain invocations, limits or machine authorship")
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "output predecessor"), items, ...(held === undefined ? {} : { contentAddress: held.contentAddress }), ...parseContinuation(event["continuation"], edges), ...parseUsage(event["usage"]), ...(typeof event["limit"] === "string" ? { limit: event["limit"] } : {}), ...(event["draft"] === undefined ? {} : { draft: edgeAt(edges, event["draft"], "output draft") }), ...(event["source"] === "machine" ? { source: "machine" as const } : {}), ...(event["awaitInput"] === true ? { awaitInput: true } : {}) }
  }
  if (kind === "return") {
    return {
      kind,
      predecessor: edgeAt(edges, event["predecessor"], "return predecessor"),
      value: edgeAt(edges, event["value"], "return value"),
      ...source,
      ...parseContinuation(event["continuation"], edges),
      ...parseUsage(event["usage"]),
      ...(event["notes"] === undefined ? {} : { notes: edgeAt(edges, event["notes"], "return notes") }),
      ...(Array.isArray(event["unconfirmed"]) ? { unconfirmed: event["unconfirmed"].filter((held): held is string => typeof held === "string") } : {}),
    }
  }
  if (kind === "result") {
    return { kind, predecessor: edgeAt(edges, event["predecessor"], "result predecessor"), request: edgeAt(edges, event["request"], "result request"), slot: natural(event["slot"], "result slot"), value: edgeAt(edges, event["value"], "result value") }
  }
  throw new Error("unknown event")
}

export const appendEvent = (memory: Memory, event: Event): Address => {
  // Content stands independently of its execution predecessor. Historical inline
  // records remain readable; every new admission uses the addressed spelling.
  if (event.kind === "input" || event.kind === "output") {
    const content = event.kind === "input" ? event.content : event.items.filter(isOutputContent)
    // Addressed input transfers an existing Content value, including its bindings.
    // Fresh operator text has no bound references merely because it spells hashes.
    if (event.kind === "input" ? event.contentAddress === undefined : content.length > 0) {
      const block = contentBlock(content, event.kind !== "input")
      event = { ...event, contentAddress: memory.append(block.data(), block.edges) }
    }
  }
  const edges = eventEdges(event)
  const body = encodeJson(eventJson(event, edges))
  return memory.append(body, edges)
}

const decodedEvent = (block: Block, address: Address, get: (address: Address) => Block | undefined): Event => {
  const body = block.data()
  const event = parseEvent(decodeJson(body), block.edges, get)
  const expected = eventEdges(event)
  if (!Address.same(expected, block.edges)) throw new Error(`event has unused edges: ${address}`)
  if (!equalBytes(body, encodeJson(eventJson(event, expected)))) throw new Error(`event is not canonical: ${address}`)
  return event
}

export const readEvent = (memory: Pick<Memory, "get">, address: Address): Event => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`event does not stand: ${address}`)
  return decodedEvent(block, address, held => memory.get(held))
}

export type EventReader = ((address: Address) => Event) & Readonly<{ verify: (address: Address) => void }>

/** One synchronous observation shares validated events, including wide requests.
 * A new observation starts empty and revalidates storage through Memory.get. */
export const eventReader = (memory: Memory): EventReader => {
  const blocks = new Map<string, Block>()
  const observed = new Map<string, Event>()
  const get = (address: Address): Block => {
    const key = address.toString()
    let block = blocks.get(key)
    if (block === undefined) {
      block = memory.get(address)
      if (block === undefined) throw new Error(`event does not stand: ${address}`)
      blocks.set(key, block)
    }
    return block
  }
  const read = (address: Address): Event => {
    const key = address.toString()
    let event = observed.get(key)
    if (event === undefined) {
      event = decodedEvent(get(address), address, get)
      observed.set(key, event)
    }
    return event
  }
  return Object.assign(read, { verify: (address: Address): void => { get(address) } })
}

/** The answer is not its timing: what a receipt says, for the loop guard's eye, is its content without the volatile
 * measure of how long the act took (`ms`), which differs on every run of the same command and would hide a line that
 * asks the computer the same question and gets the same answer; a value that is not a JSON object is its address. */
/** What differs between two runs of one line that answered alike: the clock, the identity and the journal of the
 * process, the look at it, and the pids it left; the guard names a repeat by the rest (caffe-cifar-10 2026-09-09:
 * four byte-identical make lines were never counted, their journal paths differing). */
const VOLATILE = new Set(["ms", "journal", "process", "liveness", "left"])
export const answerOf = (memory: Memory, value: Address): string => {
  const block = memory.get(value)
  if (block === undefined) return value.toString()
  try {
    const held = decodeJson(block.data())
    if (!isJsonObject(held)) return value.toString()
    return decodeUtf8(encodeJson(Object.fromEntries(Object.entries(held).filter(([key]) => !VOLATILE.has(key)))))
  } catch { return value.toString() }
}

export const invocationAt = (memory: Pick<Memory, "get">, request: Address, slot: number, read?: EventReader): Invocation => {
  const event = read === undefined ? readEvent(memory, request) : read(request)
  if (event.kind !== "output") throw new Error("request is not an output")
  const invocation = event.items.filter(isInvocation)[slot]
  if (invocation === undefined) throw new Error("request slot is not an invocation")
  return invocation
}

/** Canonical by-value representation of one model Content value. */
export const contentBlock = (content: Content, bindReferences = true): Block => {
  const references = content.flatMap(part => !bindReferences || part.kind !== "text" ? []
    : textReferences(part.text).map(token => parseReference(token, "content")))
  const edges = edgeSet([...contentEdges(content), ...references])
  const edge = indexer(edges)
  return new Block(encodeJson(content.map((part) => contentJson(part, edge))), edges)
}

export const appendContent = (memory: Memory, content: Content): Address => {
  const block = contentBlock(content)
  return memory.append(block.data(), block.edges)
}

export const decodeContent = (block: Block): Content => {
  // Strict UTF-8 decoding is injective, so comparing canonical text once is the
  // same law as comparing re-encoded bytes, without a second copy of the data.
  const text = decodeUtf8(block.data())
  const content = parseContent(decodeJsonText(text), block.edges)
  // Reads validate the recorded bindings; today's write policy cannot add edges
  // to historical speech or turn an unbound printed address into authority.
  // Unbound text needs no reference scan: there is no edge it could leave unmentioned.
  const mentioned = block.edges.length === 0 ? undefined : new Set([...contentEdges(content).map(reference), ...content.flatMap(part => part.kind === "text" ? textReferences(part.text) : [])])
  const edge = indexer(block.edges)
  if (block.edges.some(edge => !mentioned!.has(reference(edge))) || jsonText(content.map(part => contentJson(part, edge))) !== text) throw new Error(`content is not canonical: ${block.address}`)
  return content
}

/** A rejection's cause as data: the code the record keeps, or for a record written before the code, the wall read
 * from its words of that day (the words were respelled on 2026-09-10; a replay reads the cause, not the spelling). */
export const rejectionCause = (event: Extract<Event, { kind: "rejection" }>): string | undefined =>
  event.cause ?? (event.reason === REASONING_WALL_REASON || event.reason.startsWith("hidden reasoning ran past the wall") ? REASONING_WALL_CAUSE : undefined)
