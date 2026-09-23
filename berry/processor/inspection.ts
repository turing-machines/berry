import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { difference, referrers } from "../memory/graph.ts"
import { encodeHex } from "../utils/hex.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { encodeJson, type Json } from "../utils/json.ts"
import type { ToolDefinition } from "../model.ts"
import { argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation } from "./invocation.ts"
import { readEvent, isOutputContent } from "./record.ts"
import { reference } from "./references.ts"
import { toolLabelAt } from "./context-descriptor.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"

const addressSchema = { type: "string", pattern: REFERENCE_PATTERN } as const
const pageSchema = { offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 100 } } as const
export type InspectionLimits = Readonly<{ blocks: number; bytes: number }>

const integer = (value: Json | undefined, fallback: number, minimum: number, maximum: number, name: string): number => {
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`${name} must be an integer from ${minimum} through ${maximum}`)
  return value
}

/** A query has finite work even when its root names a much larger record. Failure never means no matches. */
export const inspectionReader = (memory: Memory, limits: InspectionLimits, signal?: AbortSignal): Pick<Memory, "get"> => {
  let reads = 0
  let bytes = 0
  return { get(address) {
    signal?.throwIfAborted()
    if (++reads > limits.blocks) throw new Error(`inspection exceeds ${limits.blocks} Block reads; choose a smaller root`)
    const block = memory.get(address)
    if (block === undefined) throw new Error(`inspection reaches absent Block ${address}`)
    bytes += block.data().length + block.edges.length * 32 + 4
    if (bytes > limits.bytes) throw new Error(`inspection exceeds ${limits.bytes} bytes; choose a smaller root`)
    return block
  } }
}

/** Preview words are data, never a source of reference authority. Only selected roots and rows supply edges. */
type Row = Readonly<{ value: Json; edges: readonly Address[] }>
const page = (memory: Memory, rows: Iterable<Row>, args: Readonly<Record<string, Json>>, scope: Json, roots: readonly Address[], bytes: number, signal?: AbortSignal): Address => {
  const offset = integer(args.offset, 0, 0, Number.MAX_SAFE_INTEGER, "offset")
  const limit = integer(args.limit, 20, 1, 100, "limit")
  const items: Json[] = []
  const edges: Address[] = [...roots]
  let at = 0
  let next: number | undefined
  for (const row of rows) {
    signal?.throwIfAborted()
    if (at++ < offset) continue
    const candidate = { scope, offset, items: [...items, row.value], next: at }
    if (items.length >= limit || encodeJson(candidate).length > bytes) {
      if (items.length === 0) throw new Error("inspection row exceeds resultBytes; increase the result bound")
      next = at - 1
      break
    }
    items.push(row.value)
    edges.push(...row.edges)
  }
  if (offset > at) throw new Error(`offset ${offset} is past the ${at} matching entries`)
  signal?.throwIfAborted()
  const data = encodeJson({ scope, offset, items, ...(next === undefined ? {} : { next }) })
  if (data.length > bytes) throw new Error("inspection page exceeds resultBytes")
  return memory.append(data, edges)
}

class History implements Tool {
  readonly #bytes: number
  readonly #limits: InspectionLimits
  readonly definition: ToolDefinition = {
    name: "history",
    description: "Read execution events newest first from an explicit visible head, stopping at origin or frame. Returns event addresses and bounded previews; load an event for exact bytes and edges. text is an optional case-sensitive literal filter over recorded event JSON and its own message content, not semantic search or arbitrary linked payloads. offset/limit page matches; continue at next with the same head and text. No next means this computation segment is exhausted, never the whole Memory.",
    parameters: { type: "object", required: ["head"], additionalProperties: false, properties: { head: addressSchema, text: { type: "string" }, ...pageSchema } },
  }
  constructor(bytes: number, limits: InspectionLimits) {
    this.#bytes = bytes
    this.#limits = limits
  }
  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["head"], ["text", "offset", "limit"])
    const head = argumentEdge(memory, invocation.argument, args.head, "history.head")
    if (args.text !== undefined && typeof args.text !== "string") throw new Error("history.text must be a string")
    const read = inspectionReader(memory, this.#limits, signal)
    // A head that is no event is refused by what it is, before the walk: a compiled descriptor's bytes open with a
    // binary index, and the parser's words ("Unexpected token '\u0000'…") reached the model as the call's failure
    // (Stan staging trace 2026-09-23, task ce41d1ab).
    try { readEvent(read, head) } catch (error) {
      if ((error as Error).name === "AbortError" || /^inspection exceeds/.test((error as Error).message)) throw error
      const named = toolLabelAt(read, head)
      throw new Error(`history reads an execution line from one of its events; ${reference(head)} is not an event${named === reference(head) ? "" : ` (it is the definition of ${named})`}. Read it with load, or give history a head from a result, a session receipt or the observation`)
    }
    function* rows(): Generator<Row> {
      let cursor: Address | undefined = head
      while (cursor !== undefined) {
        const block = read.get(cursor)!
        const event = readEvent({ get: address => address.equals(cursor!) ? block : read.get(address) }, cursor)
        const text = decodeUtf8(block.data())
        const content = event.kind === "input" ? event.content : event.kind === "output" ? event.items.filter(isOutputContent) : []
        const words = content.filter(part => part.kind === "text").map(part => part.text).join("\n")
        if (args.text === undefined || text.includes(args.text as string) || words.includes(args.text as string)) yield { value: { address: reference(cursor), kind: event.kind, preview: (words || text).slice(0, 160).replace(/[\uD800-\uDBFF]$/, ""), bytes: block.data().length }, edges: [cursor] }
        cursor = event.kind === "origin" || event.kind === "frame" ? undefined : event.predecessor
      }
    }
    return Promise.resolve(page(memory, rows(), args, { head: reference(head), ...(args.text === undefined ? {} : { text: args.text }) }, [head], this.#bytes, signal))
  }
}

class Referrers implements Tool {
  readonly #bytes: number
  readonly #limits: InspectionLimits
  readonly definition: ToolDefinition = {
    name: "referrers",
    description: "Find direct references to a visible target inside an explicit visible root's graph closure. Includes notes made by store({value:{about:target,...}}); load returned Blocks to interpret them. An edge proves a reference, not endorsement, truth or supersession. Results have deterministic traversal order, not time order. offset/limit page matches; continue at next with the same root and target. No next means no further matches in this root only.",
    parameters: { type: "object", required: ["root", "target"], additionalProperties: false, properties: { root: addressSchema, target: addressSchema, ...pageSchema } },
  }
  constructor(bytes: number, limits: InspectionLimits) {
    this.#bytes = bytes
    this.#limits = limits
  }
  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["root", "target"], ["offset", "limit"])
    const root = argumentEdge(memory, invocation.argument, args.root, "referrers.root")
    const target = argumentEdge(memory, invocation.argument, args.target, "referrers.target")
    const read = inspectionReader(memory, this.#limits, signal)
    const rows = function* (): Generator<Row> {
      for (const address of referrers(read, root, target)) yield { value: reference(address), edges: [address] }
    }
    return Promise.resolve(page(memory, rows(), args, { root: reference(root), target: reference(target) }, [root, target], this.#bytes, signal))
  }
}

/** One exact replacement span, not a minimal edit script. Prefix and suffix never overlap. */
const changed = (before: Uint8Array, after: Uint8Array): Readonly<{ offset: number; before: Uint8Array; after: Uint8Array }> => {
  let start = 0
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++
  let tail = 0
  while (tail < Math.min(before.length, after.length) - start && before[before.length - tail - 1] === after[after.length - tail - 1]) tail++
  return { offset: start, before: before.subarray(start, before.length - tail), after: after.subarray(start, after.length - tail) }
}

const excerpt = (bytes: Uint8Array): Json => {
  const head = bytes.subarray(0, 128)
  let preview: { text: string } | { hex: string }
  try { preview = { text: decodeUtf8(head) } } catch { preview = { hex: encodeHex(head) } }
  return { bytes: bytes.length, shownBytes: head.length, ...preview }
}

class Diff implements Tool {
  readonly #bytes: number
  readonly #limits: InspectionLimits
  readonly definition: ToolDefinition = {
    name: "diff",
    description: "Compare explicit visible before/after Blocks. mode=value (default) reports one exact byte replacement span and direct edge additions/removals; previews are at most 128 bytes, offsets are zero-based bytes, not characters. mode=graph reports closure(after) minus closure(before) as added, and the reverse as removed. Removed means unreachable from that root, never deleted from Memory. Neither mode infers semantic equivalence. offset/limit page changes; continue at next with the same operands and mode.",
    parameters: { type: "object", required: ["before", "after"], additionalProperties: false, properties: { before: addressSchema, after: addressSchema, mode: { type: "string", enum: ["value", "graph"] }, ...pageSchema } },
  }
  constructor(bytes: number, limits: InspectionLimits) {
    this.#bytes = bytes
    this.#limits = limits
  }
  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    exactArguments(args, ["before", "after"], ["mode", "offset", "limit"])
    const before = argumentEdge(memory, invocation.argument, args.before, "diff.before")
    const after = argumentEdge(memory, invocation.argument, args.after, "diff.after")
    const mode = args.mode ?? "value"
    if (mode !== "value" && mode !== "graph") throw new Error("diff.mode must be value or graph")
    const read = inspectionReader(memory, this.#limits, signal)
    function* rows(): Generator<Row> {
      let delta: Readonly<{ added: readonly Address[]; removed: readonly Address[] }>
      if (mode === "graph") delta = difference(read, before, after)
      else {
        const left = read.get(before)!
        const right = read.get(after)!
        const span = changed(left.data(), right.data())
        if (span.before.length !== 0 || span.after.length !== 0) yield { value: { kind: "data", offset: span.offset, before: excerpt(span.before), after: excerpt(span.after) }, edges: [] }
        const old = new Set(left.edges.map(String))
        const fresh = new Set(right.edges.map(String))
        delta = { added: right.edges.filter(edge => !old.has(String(edge))), removed: left.edges.filter(edge => !fresh.has(String(edge))) }
      }
      for (const kind of ["added", "removed"] as const) for (const address of delta[kind]) yield { value: { kind, address: reference(address) }, edges: [address] }
    }
    return Promise.resolve(page(memory, rows(), args, { before: reference(before), after: reference(after), mode }, [before, after], this.#bytes, signal))
  }
}

export const DEFAULT_INSPECTION_LIMITS: InspectionLimits = Object.freeze({ blocks: 100_000, bytes: 64 * 1024 * 1024 })

export const inspectionTools = (resultBytes: number, limits: InspectionLimits = DEFAULT_INSPECTION_LIMITS): readonly Tool[] => {
  const held = Object.freeze({ ...limits })
  for (const [name, value] of Object.entries({ resultBytes, ...held })) if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`inspection ${name} must be a positive integer`)
  return [new History(resultBytes, held), new Diff(resultBytes, held), new Referrers(resultBytes, held)]
}
