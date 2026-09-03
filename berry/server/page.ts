import type { Block, Content } from "../memory/block.ts"
import { callsOf, childHeadOf, contentOf } from "../memory/block.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import { Quote } from "../memory/quote.ts"
import { Sequence } from "../memory/sequence.ts"
import { Tree } from "../memory/tree.ts"
import type { ModelMessage } from "../model/model.ts"
import { costOf, type Spent } from "../processor/accounting.ts"
import { recordedSystem } from "../processor/record.ts"
import { frameCallOf, frameOf } from "../processor/fork.ts"
import type { World } from "../world/port.ts"
import type { FrameRow, LineageRow, ResourcePage, ResourceSpend, SightMessage, SightPage, TracePage, WireBlock, WireBody, WireContent, WireJson, WireOutputItem, WirePart } from "./wire.ts"
import { WIRE_QUOTE_CHARS } from "./wire.ts"

/** THE PAGE: the record's face on the wire — a Block, the trace with its
 * register file and frames, the compiled sight, one lineage row, the
 * resource table. A pure projection of what stands: every number is
 * derived from the record and the world's fold, and nothing commits. The
 * wire types stay sealed in wire.ts for the client; their one projection
 * from the record is here. */

/** The three operator doors a page reports as standing or fixed. */
export type PageDoors = Readonly<{ models: readonly string[]; install: boolean; declare: boolean }>

export const wireBlock = (world: World, block: Block): WireBlock => ({
  id: block.address.value,
  parents: block.parents.map((parent) => parent.value),
  body: wireBody(world, block),
  provenance: block.provenance,
})

const wireBody = (world: World, block: Block): WireBody => {
  const body = block.body
  switch (body.kind) {
    case "input": return { kind: "input", content: wireContent(world, body.content) }
    case "data": return { kind: "data", content: wireContent(world, body.content) }
    case "output": return {
      kind: "output",
      status: body.status,
      items: body.items.map((item): WireOutputItem => item.kind === "call"
        ? { kind: "call", tool: item.tool, args: item.args as WireJson }
        : wireContent(world, [item])[0] as WirePart),
      ...(body.status === "incomplete" && body.reason !== undefined ? { reason: body.reason } : {}),
      ...(body.continuation === undefined ? {} : { continuation: body.continuation as WireJson }),
      ...(body.usage === undefined ? {} : { usage: body.usage }),
    }
    case "result": return { kind: "result", content: wireContent(world, body.content), ...(body.call === undefined ? {} : { call: body.call.value }), ...(body.at === undefined ? {} : { at: body.at }) }
    case "bytes": return { kind: "bytes", mediaType: body.mediaType, size: body.size, chunks: body.chunks.map((chunk) => ({ leaf: chunk.leaf.value, size: chunk.size })) }
  }
}

const wireContent = (world: World, content: Content): WireContent =>
  content.map((part): WirePart => {
    if (part.kind === "block") return { kind: "block", block: part.block.value }
    if (part.kind === "quote") {
      const text = Quote.of(world.memory, part)
      return {
        kind: "quote",
        block: part.block.value,
        ...(part.offset === undefined ? {} : { offset: part.offset }),
        ...(part.end === undefined ? {} : { end: part.end }),
        text: text.slice(0, WIRE_QUOTE_CHARS),
        length: text.length,
      }
    }
    return part as WirePart
  })

const sightMessage = (message: ModelMessage): SightMessage => ({
  address: message.address.value,
  role: message.role,
  content: message.content.map((block): WirePart => {
    if (block.type === "text") return { kind: "text", text: block.text }
    if (block.type === "tool_call") return { kind: "json", value: { tool_call: { id: block.callId, name: block.name, args: block.args as WireJson } } }
    if (block.type === "payload") return { kind: "json", value: { payload: { descriptor: block.descriptor.value, mediaType: block.mediaType, size: block.size } } }
    return { kind: "json", value: { tool_result: { id: block.callId, content: block.content, error: block.error === true } } }
  }),
})

/** One block's compact face: first words, the called tool, a
 * receipt's verdict — enough to recognize the moment, never the
 * content itself. */
export const lineageRow = (block: Block): LineageRow => {
  const words = (content: Content): string =>
    content.filter((part) => part.kind === "text").map((part) => (part.kind === "text" ? part.text : "")).join(" ").replace(/\s+/g, " ").trim().slice(0, 140)
  const compact = (content: Content): string => {
    const part = content.find((held) => held.kind === "json")
    if (part?.kind !== "json") return ""
    try {
      return JSON.stringify(part.value).slice(0, 120)
    } catch {
      return ""
    }
  }
  const body = block.body
  const base = { address: block.address.value, provenance: block.provenance }
  if (body.kind === "bytes") {
    return { ...base, kind: "bytes", summary: `${body.mediaType} · ${body.size} bytes` }
  }
  if (body.kind === "input") {
    return { ...base, kind: "input", summary: words(body.content) || compact(body.content) || "input" }
  }
  if (body.kind === "output") {
    const call = callsOf(body.items)[0]
    const spokenCall = call === undefined ? "" : `${call.tool} ${JSON.stringify(call.args ?? null).slice(0, 90)}`
    return {
      ...base,
      kind: "output",
      summary: words(contentOf(body.items)) || spokenCall || body.status,
      status: body.status,
      ...(call === undefined ? {} : { tool: call.tool }),
    }
  }
  if (body.kind === "result") {
    return { ...base, kind: "result", summary: compact(body.content) || words(body.content) || "result" }
  }
  // a data block: a root declaration separates sections on the spine;
  // a Tree or Sequence names its shape; plain data speaks its words
  const value = block.content.find((part) => part.kind === "json")
  const configured = value?.kind === "json" && CanonicalCodec.isRecord(value.value) ? value.value : undefined
  if (configured !== undefined && typeof configured["system"] === "string" && typeof configured["namespace"] === "string" && typeof configured["tools"] === "string") {
    return { ...base, kind: "data", summary: `declaration · model ${String(configured["model"] ?? "?")}`, declaration: true }
  }
  const tree = Tree.of(block)
  if (tree !== undefined) return { ...base, kind: "data", summary: `tree · ${tree.entries.length} entries` }
  const sequence = Sequence.of(block)
  if (sequence !== undefined) return { ...base, kind: "data", summary: `sequence · ${sequence.values.length} values` }
  return { ...base, kind: "data", summary: words(block.content) || compact(block.content) || "data" }
}

export const tracePage = (world: World, doors: PageDoors): TracePage => {
  const registers = world.registers
  const blocks = world.lineage(world.projection())
  const graph = new Graph(world.memory)
  const trace = blocks.map((block) => wireBlock(world, block))
  const descriptors = new Map<string, WireBlock>()
  for (const block of blocks) {
    const written = block.content.flatMap((part) => part.kind === "block" ? [part.block] : [])
    const designated = block.body.kind === "output" ? block.parents.slice(1) : []
    const references = [...written, ...designated]
    for (const reference of references) {
      if (descriptors.has(reference.value)) continue
      const referenced = world.read(reference)
      if (referenced === undefined) continue
      if (referenced.body.kind === "bytes" || Tree.of(referenced) !== undefined) descriptors.set(reference.value, wireBlock(world, referenced))
    }
  }
  const queue: string[] = []
  for (let at = blocks.length - 1; at >= 0 && blocks[at]?.body.kind !== "output"; at -= 1) {
    const block = blocks[at]
    if (block?.body.kind === "input") queue.unshift(block.address.value)
  }
  const returned = new Set<string>()
  for (const block of blocks) {
    const head = childHeadOf(block.body)
    if (head === undefined) continue
    const frame = frameOf(world.memory, graph, head)
    if (frame !== undefined) returned.add(frame.value)
  }
  const tag = world.read(registers.tag)
  const systemPart = tag?.content.find((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value))
  const system = systemPart?.kind === "json" && CanonicalCodec.isRecord(systemPart.value) && typeof systemPart.value["system"] === "string"
    ? systemPart.value["system"]
    : undefined
  // nothing suspends under the uniform form: a frame is `returned` once
  // its value stands, `current` otherwise — alive by the record,
  // wakeable by law; the top is always current
  const frames: FrameRow[] = [{ ...(system === undefined ? {} : { system }), state: "current" }]
  for (const block of blocks) {
    // only the processor's frame entry is a frame; a model's request —
    // any arity, one included — is the fork point, never a frame row
    const call = frameCallOf(world.memory, graph, block)
    if (call === undefined) continue
    const state = returned.has(block.address.value) ? "returned" : "current"
    const system = CanonicalCodec.isRecord(call.args) ? recordedSystem(world.memory, call.args["system"], block.parents) : undefined
    frames.push({ frame: block.address.value, ...(system === undefined ? {} : { system: system.value }), state })
  }
  let tools: readonly string[] = []
  const bindings: Record<string, string> = {}
  const names: Record<string, string> = {}
  try {
    const context = world.context()
    tools = context.tools.map((tool) => tool.name)
    const labels = [...context.addresses]
      .filter(([designation]) => !designation.startsWith("#"))
      .sort(([left], [right]) => {
        const relative = Number(left.startsWith("./")) - Number(right.startsWith("./"))
        return relative !== 0 ? relative : left < right ? -1 : left > right ? 1 : 0
      })
    for (const [label, address] of labels) {
      bindings[label] = address.value
      names[address.value] ??= label
    }
  } catch {
    /* an invalid register file still has a trace; its view tables do not */
  }
  let resources: ResourcePage | undefined
  try {
    resources = resourcePage(world, doors.declare)
  } catch {
    /* an invalid register file has no fold; the page still stands */
  }
  return {
    model: world.modelName,
    ...(resources === undefined ? {} : { resources }),
    models: doors.models,
    install: doors.install,
    machineId: world.identity,
    epoch: world.epoch,
    status: "open",
    tip: registers.head.value,
    trace,
    queue,
    busy: world.busy,
    state: {
      bindings,
      config: {
        head: registers.head.value,
        base: registers.base.value,
        tag: registers.tag.value,
        ...(registers.frame === undefined ? {} : { frame: registers.frame.value }),
        tools,
      },
    },
    frames,
    names,
    descriptors: [...descriptors.values()],
    views: world.views(),
  }
}

/** THE RESOURCE PAGE: the declared table and the fold's numbers — the
 * contract's whole spend, the cost by the declared price row, and each
 * live frame's own spend — read from the record with the page. */
const resourcePage = (world: World, declare: boolean): ResourcePage => {
  const spend = (spent: Spent): ResourceSpend => ({ steps: spent.steps, tokens: spent.tokens, acts: spent.acts, bytes: spent.bytes, contract: spent.contract.value })
  const declared = Object.fromEntries(Object.entries(world.resources).filter((entry): entry is [string, number] => typeof entry[1] === "number"))
  const total = world.spent()
  const price = world.price
  const graph = new Graph(world.memory)
  const top = world.registers.head
  const frames = world.projection()
    .filter((head) => !head.equals(top))
    .flatMap((head) => {
      const frame = frameOf(world.memory, graph, head)
      return frame === undefined ? [] : [{ frame: frame.value, head: head.value, spent: spend(world.spentAt(head)) }]
    })
  return {
    declared,
    spent: spend(total),
    ...(price === undefined ? {} : { cost: { usd: costOf(total.tokens, price), basis: "list" as const } }),
    frames,
    declare,
  }
}

export const sightPage = (world: World): SightPage => {
  const context = world.context()
  return {
    system: { address: context.system.address.value, content: [{ kind: "text", text: context.system.text }] },
    messages: context.messages.map((message) => sightMessage(message)),
    tools: context.tools.map((tool) => tool.name),
  }
}
