import { Address } from "../memory/address.ts"
import type { Block, Content, Part } from "../memory/block.ts"
import { blocksOf, callsOf } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Quote } from "../memory/quote.ts"
import { Tree } from "../memory/tree.ts"
import { ProcessorFault } from "./fault.ts"
import type { Arguments, Instruction } from "./instruction.ts"
import { relocateOperand } from "./instruction.ts"
import { blockAt, lineageAt, operandOf } from "./record.ts"
import { priorRegisters } from "./registers.ts"
import { Resolver } from "./resolver.ts"

/** LOAD: the one reading instruction. A point load names visible values
 * and answers with their addresses (a result shell reads as the values it
 * carried); a path folds a Tree by its labels; `to` reads a forward
 * stretch of the line; offset/limit page one text value. THE PAGE IS A
 * QUOTE: a page is the source's own text between two bounds, so the
 * record holds the edge and the bounds, never a second copy. LOAD owns
 * its exact operand positions — no argument is scanned for addresses. */

type ReadSelection = Readonly<{ from: Address; to: Address; offset?: number; limit?: number }>
type ReadPlan = Readonly<{ points: readonly Address[]; selections: readonly ReadSelection[] }>

const json = new CanonicalCodec()

/** The line span one character slice covers, in the coordinate a file
 * preview or grep -n speaks: a line offset copied into a character offset
 * is then visible at the first page instead of being read as content. */
const lineSpan = (text: string, offset: number, end: number): Readonly<{ from: number; to: number; of: number }> => {
  if (text === "") return { from: 0, to: 0, of: 0 }
  // a newline terminates the line before it; the final character, newline
  // or not, opens no further line — the count a preview or wc -l gives
  let at = 0
  let from = 1
  for (; at < offset; at += 1) if (text.charCodeAt(at) === 10) from += 1
  let to = from
  for (; at < end - 1; at += 1) if (text.charCodeAt(at) === 10) to += 1
  let of = to
  for (; at < text.length - 1; at += 1) if (text.charCodeAt(at) === 10) of += 1
  return { from, to, of }
}

const lineCount = (text: string): number => lineSpan(text, 0, text.length).of

/** The one spelling of load's page bounds: offset non-negative, limit positive. */
const pageBounds = (offset: Json | undefined, limit: Json | undefined): Readonly<{ offset?: number; limit?: number }> => {
  if (offset !== undefined && (!Number.isSafeInteger(offset) || (offset as number) < 0)) {
    throw new ProcessorFault("parse_failure", "load offset must be a non-negative integer")
  }
  if (limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) <= 0)) {
    throw new ProcessorFault("parse_failure", "load limit must be a positive integer")
  }
  return { ...(offset === undefined ? {} : { offset: offset as number }), ...(limit === undefined ? {} : { limit: limit as number }) }
}

const readPlan = (memory: Memory, graph: Graph, args: Arguments, addresses: Resolver): ReadPlan => {
  const source = args["from"]
  const path = args["path"]
  const to = args["to"]
  if (to !== undefined && (args["offset"] !== undefined || args["limit"] !== undefined)) throw new ProcessorFault("parse_failure", "load takes either to (a forward stretch of the line) or offset/limit (one text page), never both: drop to to page from, or drop offset and limit to read the stretch. A value a result already shows in the window needs no load at all — answer from it.")
  if (path !== undefined && to !== undefined) throw new ProcessorFault("parse_failure", "load takes either path (labels inside a Tree) or to (a forward stretch), never both: drop one. A result block has no labels; the value it carries already stands in the window.")
  const { offset: explicitOffset, limit } = pageBounds(args["offset"], args["limit"])
  const points = readPoints(memory, source, addresses)
  if (to !== undefined && points.length !== 1) throw new ProcessorFault("parse_failure", "load to requires point cardinality")
  if (path !== undefined && points.length !== 1) throw new ProcessorFault("parse_failure", "load path requires point cardinality")
  const spelledSource = Array.isArray(source) ? source[0] : source
  const selected = path === undefined ? points : [treeSelection(memory, points[0] as Address, path, typeof spelledSource === "string" ? spelledSource : json.stringify(spelledSource ?? null))]
  if (to !== undefined) return { points, selections: [{ from: selected[0] as Address, to: operandOf(addresses, to) }] }

  if (!Array.isArray(source) && path === undefined && explicitOffset === undefined && limit === undefined) {
    throw new ProcessorFault("parse_failure", "point load must record from as a vector")
  }
  const offset = explicitOffset ?? (limit === undefined ? undefined : 0)
  const selections = selected.map((point): ReadSelection => {
    const from = offset === undefined ? point : pageSource(memory, graph, point)
    return { from, to: from, ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }) }
  })
  return { points, selections }
}

const readPoints = (memory: Memory, source: Json | undefined, addresses: Resolver): readonly Address[] => {
  const values = Array.isArray(source) ? source : [source]
  if (values.length === 0) throw new ProcessorFault("parse_failure", "load from must not be empty")
  return Address.unique(values.map((held) => point(memory, addresses, held)))
}

/** One read point: a visible designation, or a path spelled under a
 * visible binding — the binding's Tree folded by the remaining labels. */
const point = (memory: Memory, addresses: Resolver, value: unknown): Address => {
  let located: Readonly<{ address: Address; path: readonly string[] }>
  try {
    located = addresses.locate(value)
  } catch (error) {
    throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "address is not visible", { cause: error })
  }
  return located.path.length === 0 ? located.address : treeSelection(memory, located.address, [...located.path], typeof value === "string" ? value : json.stringify(value as Json))
}

/** A Tree path is a derived graph selector, not another Resolver grammar.
 * Its root is the sole admitted capability; immutable labelled edges make
 * the selected address deterministic and replayable without host names. */
const treeSelection = (memory: Memory, root: Address, value: Json, spelled: string): Address => {
  if (!Array.isArray(value) || value.length === 0 || value.some((label) => typeof label !== "string" || label === "")) {
    throw new ProcessorFault("parse_failure", "load path must be a non-empty array of non-empty Tree labels")
  }
  const labels = value as readonly string[]
  let cursor = root
  for (const [at, label] of labels.entries()) {
    // The fault teaches at the point of failure: which value the path
    // descended, what it is, and the mending act (a live model spelled a
    // Payload as `from` and a sibling file as `path`, then walked away).
    const under = at === 0 ? `from (${spelled})` : `label ${json.stringify(labels[at - 1] ?? "")}`
    const tree = Tree.of(memory.get(cursor))
    if (tree === undefined) {
      throw new ProcessorFault("parse_failure", `load path ${json.stringify(labels.slice(at))} descends ${under}, which is ${valueKind(memory, cursor)}, not a Tree. A path reads only the labels of a Tree: load that value with no path, or spell from as the Tree that holds ${json.stringify(label)}.`)
    }
    const next = tree.get(label)
    if (next === undefined) {
      const held = tree.entries.map((entry) => entry.label)
      const listed = held.length === 0 ? "none" : `${held.slice(0, 24).join(", ")}${held.length > 24 ? `, … ${held.length - 24} more` : ""}`
      const sugar = label.includes("/") ? " — a path item is one label; spell a descent as separate items" : ""
      throw new ProcessorFault("address_not_found", `load path ${json.stringify(labels)} does not stand in the selected Tree: ${under} holds no label ${json.stringify(label)}; its labels are ${listed}${sugar}.`)
    }
    cursor = next
  }
  return cursor
}

/** The one spelling of what a non-Tree value is, for a fault that names it. */
const valueKind = (memory: Memory, address: Address): string => {
  const block = blockAt(memory, address)
  return block.body.kind === "bytes" ? `a ${block.body.mediaType} Payload of ${block.body.size} bytes` : `a ${block.body.kind} block`
}

const read = (memory: Memory, graph: Graph, selection: ReadSelection, at: number, output: Block, page: number): Content => {
  const { from, to } = selection
  if (from.equals(to)) {
    const block = blockAt(memory, from)
    // a value reads as text by its bytes, not its label: a page of a
    // binary is refused naming the operands the model used, the medium
    // and the size — never an operand it did not write
    const payload = block.body.kind === "bytes" ? Payload.open(memory, from) : undefined
    const textual = payload?.isText()
    if (payload !== undefined && selection.offset !== undefined && textual !== true) {
      throw new ProcessorFault("parse_failure", `load limit and offset page a text value; this value is ${payload.mediaType} of ${payload.size} bytes and not UTF-8 text: load it with neither for its descriptor, and read the medium with a modality or place it with write_file`)
    }
    if (selection.offset !== undefined || textual === true) {
      const offset = selection.offset ?? 0
      const text = Quote.text(memory, from)
      if (offset > 0 && offset >= text.length) {
        throw new ProcessorFault("parse_failure", `load offset ${offset} is past the end: the text has ${text.length} characters (${lineCount(text)} lines), so the last page starts below ${text.length}`)
      }
      const window = Math.min(selection.limit ?? page, page)
      const end = Math.min(text.length, offset + window)
      // THE PAGE IS A QUOTE: the slice is the source's own text between
      // two bounds, so the record holds the edge and the bounds, never a
      // second copy of the characters; the source's own typed children
      // stay named beside it
      const references = blocksOf(block.content).flatMap((address) => address.equals(from) ? [] : [{ kind: "block" as const, block: address }])
      return [{ kind: "json", value: { ok: true, at, offset, ...(selection.limit === undefined ? {} : { limit: window }), remaining: Math.max(0, text.length - end), ...(end < text.length ? { next: end } : {}), line: lineSpan(text, offset, end) } }, { kind: "quote", block: from, offset, end }, ...references]
    }
    return [{ kind: "json", value: { ok: true, at } }, ...valuesOf(memory, block).map((value) => ({ kind: "block" as const, block: value }))]
  }
  if (selection.offset !== undefined) throw new ProcessorFault("parse_failure", "load offset applies to one block")
  const stretch = lineageAt(memory, graph, priorRegisters(memory, graph, output).head).stretch(from, to)
  if (stretch === undefined) throw new ProcessorFault("address_not_found", "load range is not a forward stretch of this lineage")
  return [{ kind: "json", value: { ok: true, at } }, ...stretch.map((block) => ({ kind: "block" as const, block: block.address }))]
}

/** A bare point reading resolves a pair to its value: a result Block
 * stands for the blocks it carried, so reading it reads those, however
 * many result shells stand between. Offset reads stay on the named
 * Block — the zipper suffix names that exact continuation spelling. */
const valuesOf = (memory: Memory, block: Block): readonly Address[] => {
  if (block.body.kind !== "result") return [block.address]
  const carried = blocksOf(block.body.content)
  if (carried.length === 0) return [block.address]
  return carried.flatMap((address) => valuesOf(memory, blockAt(memory, address)))
}

/** §8: an offset-load result is a typed continuation of its source. The
 * source comes from immutable instruction bytes, not a continuation table. */
const pageSource = (memory: Memory, graph: Graph, address: Address): Address => {
  const seen = new Set<string>()
  let current = address
  while (!seen.has(current.value)) {
    seen.add(current.value)
    const result = memory.get(current)
    if (result?.body.kind !== "result") return current
    const request = result.body.call === undefined ? undefined : memory.get(result.body.call)
    if (request?.body.kind !== "output") return current
    const call = callsOf(request.body.items)[result.body.at ?? 0]
    if (call?.tool !== "load" || !CanonicalCodec.isRecord(call.args)) return current
    const from = call.args["from"]
    const point = Array.isArray(from) && from.length === 1 ? from[0] : from
    const paged = call.args["offset"] !== undefined || call.args["limit"] !== undefined
    if (!paged) return current
    const source = Resolver.recorded(point, graph.parents(request.address))
    if (source === undefined) return current
    current = source
  }
  return current
}

export const loadInstruction = (memory: Memory, graph: Graph): Instruction => ({
  validate: (args, addresses) => {
    readPlan(memory, graph, args, addresses)
  },
  relocate: (args, spelling) => {
    const relocated: Record<string, Json> = { ...args }
    const from = relocated["from"]
    const modified = relocated["path"] !== undefined || relocated["to"] !== undefined || relocated["offset"] !== undefined || relocated["limit"] !== undefined
    const relocateFrom = (value: Json): Json => {
      if (typeof value !== "string") return value
      const address = spelling.resolve(value)
      if (address === undefined) return value
      const source = relocated["offset"] === undefined && relocated["limit"] === undefined ? address : pageSource(memory, graph, address)
      return spelling.addressOf(source)
    }
    if (Array.isArray(from)) {
      const recorded = from.map(relocateFrom)
      const unique = recorded.filter((value, at) => {
        const spelled = json.stringify(value)
        return recorded.findIndex((held) => json.stringify(held) === spelled) === at
      })
      relocated["from"] = unique.length === 1 && modified
        ? unique[0] as Json
        : unique
    } else if (typeof from === "string") {
      const value = relocateFrom(from)
      relocated["from"] = modified ? value : [value]
    }
    relocateOperand(relocated, "to", spelling)
    return relocated
  },
  references: (args, addresses) => {
    if (!CanonicalCodec.isRecord(args)) return addresses.references(args)
    try {
      const plan = readPlan(memory, graph, args, addresses)
      return Address.unique([...plan.points, ...plan.selections.flatMap((selection) => [selection.from, selection.to])])
    } catch {
      // A malformed call still becomes an observable slot fault. Recording
      // that request must not execute its selector a second time and abort
      // the whole model transition; retain only operands that already
      // resolve independently of the rejected operation.
      return addresses.references([
        ...(args["from"] === undefined ? [] : [args["from"]]),
        ...(args["to"] === undefined ? [] : [args["to"]]),
      ])
    }
  },
  execute: (args, addresses, output, page) => {
    const content: Part[] = []
    for (const [at, selection] of readPlan(memory, graph, args, addresses).selections.entries()) content.push(...read(memory, graph, selection, at, output, page))
    return content
  },
})
