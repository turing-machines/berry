import { Address } from "../memory/address.ts"
import type { Block, Content } from "../memory/block.ts"
import { blocksOf, callsOf, childHeadOf } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Quote } from "../memory/quote.ts"
import { Tree } from "../memory/tree.ts"
import { ProcessorFault } from "./fault.ts"
import type { Arguments, Instruction, Spelling } from "./instruction.ts"
import { frameCallOf, frameOf } from "./fork.ts"
import { blockAt, lineageAt, transportedValue } from "./record.ts"
import { Resolver } from "./resolver.ts"

/** LOAD: the one reading instruction. `from` names ONE visible value — a
 * label, an address, a register word, or a path under a visible binding,
 * `binding/label/label`, which folds that Tree by its labels — and the
 * value answers as itself (a result shell reads as the values it carried);
 * offset/limit/column page one text value by THE LINE COORDINATE. THE PAGE
 * IS A QUOTE: a page is the source's own text between two bounds, so the
 * record holds the edge and the bounds, never a second copy. One value per
 * call, the market's read (`view {path}`, `resources/read {uri}`): several
 * reads are several calls in one bundle. A vector operand once swallowed
 * page numbers and needed a schema-recovery reader to unpack them; a
 * separate `path` vector and a lineage stretch `to` were never used. */

type ReadPlan = Readonly<{ root: Address; point: Address; source: Address; offset?: number; column?: number; limit?: number }>

const json = new CanonicalCodec()

/** THE LINE COORDINATE, at the operand: offset is the 1-based line the page
 * starts at (0 reads as 1 — the beginning under either habit), limit its
 * greatest number of lines, column the character within the offset line
 * the page starts at — spelled only by a receipt's next, for one line
 * longer than the window. Characters were the unit once, and a line number
 * copied from a preview into offset read the wrong page. */
const pageBounds = (offset: Json | undefined, column: Json | undefined, limit: Json | undefined): Readonly<{ offset?: number; column?: number; limit?: number }> => {
  if (offset !== undefined && (!Number.isSafeInteger(offset) || (offset as number) < 0)) {
    throw new ProcessorFault("parse_failure", "load offset is the 1-based line the page starts at: a positive integer, never a character count")
  }
  if (column !== undefined && (!Number.isSafeInteger(column) || (column as number) < 0)) {
    throw new ProcessorFault("parse_failure", "load column must be a non-negative integer: the character within the offset line the page starts at, as a receipt's next spells it")
  }
  if (column !== undefined && offset === undefined) throw new ProcessorFault("parse_failure", "load column rides offset: name the line the column is within")
  if (limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) <= 0)) {
    throw new ProcessorFault("parse_failure", "load limit must be a positive integer: the page's greatest number of lines")
  }
  const line = offset === undefined ? (limit === undefined ? undefined : 1) : Math.max(1, offset as number)
  return {
    ...(line === undefined ? {} : { offset: line }),
    ...(column === undefined || column === 0 ? {} : { column: column as number }),
    ...(limit === undefined ? {} : { limit: limit as number }),
  }
}

const readPlan = (memory: Memory, graph: Graph, args: Arguments, addresses: Resolver): ReadPlan => {
  const from = args["from"]
  if (typeof from !== "string" || from === "") {
    throw new ProcessorFault("parse_failure", "load from names one visible value: a label, an address, a register word, or a path under a visible binding spelled binding/label/label")
  }
  const bounds = pageBounds(args["offset"], args["column"], args["limit"])
  let located: Readonly<{ address: Address; path: readonly string[] }>
  try {
    located = addresses.locate(from)
  } catch (error) {
    throw new ProcessorFault("address_not_found", error instanceof Error ? error.message : "address is not visible", { cause: error })
  }
  const point = located.path.length === 0 ? located.address : treeSelection(memory, located.address, located.path, from)
  // THE TRANSPARENT SHELL pages too: a receipt carrying exactly one value
  // pages that value, as a point read denotes it (a child once loaded twelve
  // fetch receipts, read twelve one-line notations, then loaded the pages)
  const source = bounds.offset === undefined ? point : pageSource(memory, graph, transportedValue(memory, point))
  return { root: located.address, point, source, ...bounds }
}

/** A path under a binding is a derived graph selector, not another Resolver
 * grammar: the binding is the sole admitted capability; immutable labelled
 * edges make the selected address deterministic and replayable. */
const treeSelection = (memory: Memory, root: Address, labels: readonly string[], spelled: string): Address => {
  let cursor = root
  for (const [at, label] of labels.entries()) {
    // The fault teaches at the point of failure: which value the path
    // descended, what it is, and the mending act (a live model spelled a
    // Payload as the root and a sibling file as the label, then walked away).
    const under = at === 0 ? `the binding of ${json.stringify(spelled)}` : `label ${json.stringify(labels[at - 1] ?? "")}`
    const tree = Tree.of(memory.get(cursor))
    if (tree === undefined) {
      throw new ProcessorFault("parse_failure", `load from ${json.stringify(spelled)} descends ${under}, which is ${valueKind(memory, cursor)}, not a Tree: a path reads only the labels of a Tree — load that value by its own designation, or spell from as the Tree that holds ${json.stringify(label)} followed by /${label}`)
    }
    const next = tree.get(label)
    if (next === undefined) {
      const held = tree.entries.map((entry) => entry.label)
      const listed = held.length === 0 ? "none" : `${held.slice(0, 24).join(", ")}${held.length > 24 ? `, … ${held.length - 24} more` : ""}`
      throw new ProcessorFault("address_not_found", `load from ${json.stringify(spelled)} does not stand: ${under} holds no label ${json.stringify(label)}; its labels are ${listed}`)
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

const read = (memory: Memory, plan: ReadPlan, page: number): Content => {
  const block = blockAt(memory, plan.source)
  // a value reads as text by its bytes, not its label: a page of a
  // binary is refused naming the operands the model used, the medium
  // and the size — never an operand it did not write
  const payload = block.body.kind === "bytes" ? Payload.open(memory, plan.source) : undefined
  const textual = payload?.isText()
  if (payload !== undefined && plan.offset !== undefined && textual !== true) {
    throw new ProcessorFault("parse_failure", `load limit and offset page a text value; this value is ${payload.mediaType} of ${payload.size} bytes and not UTF-8 text: load it with neither for its descriptor, and read the medium with a modality or place it with write_file`)
  }
  if (plan.offset === undefined && textual !== true) {
    return [{ kind: "json", value: { ok: true } }, ...valuesOf(memory, block).map((value) => ({ kind: "block" as const, block: value }))]
  }
  const line = plan.offset ?? 1
  const column = plan.column ?? 0
  const text = Quote.text(memory, plan.source)
  const total = Quote.lineCount(text)
  const lineStart = Quote.indexOf(text, line)
  if (lineStart === undefined) {
    throw new ProcessorFault("parse_failure", `load offset ${line} is past the end: the text has ${total} lines (${text.length} characters), so the last page starts at or below ${Math.max(1, total)}`)
  }
  const newline = text.indexOf("\n", lineStart)
  const lineEnd = newline < 0 ? text.length : newline + 1
  if (column > 0 && lineStart + column >= lineEnd) {
    throw new ProcessorFault("parse_failure", `load column ${column} is past the end of line ${line}, which holds ${lineEnd - lineStart} characters`)
  }
  // THE LINE COORDINATE: whole lines up to limit and the window; a line
  // longer than the window alone is cut inside, and the cut is spelled as
  // the column the next page starts at
  const start = lineStart + column
  const most = plan.limit ?? Number.POSITIVE_INFINITY
  let cursor = start
  let lines = 0
  let inside = false
  while (cursor < text.length && lines < most) {
    const stop = ((at) => at < 0 ? text.length : at + 1)(text.indexOf("\n", cursor))
    if (stop - start > page) {
      if (lines === 0) {
        cursor = start + page
        lines = 1
        inside = true
      }
      break
    }
    cursor = stop
    lines += 1
  }
  const end = cursor
  const next = end >= text.length ? undefined : inside ? { offset: line, column: end - lineStart } : { offset: line + lines }
  // THE PAGE IS A QUOTE: the slice is the source's own text between two
  // bounds, so the record holds the edge and the bounds, never a second
  // copy of the characters; the source's own typed children stay named
  const references = blocksOf(block.content).flatMap((address) => address.equals(plan.source) ? [] : [{ kind: "block" as const, block: address }])
  return [
    { kind: "json", value: { ok: true, offset: line, ...(column === 0 ? {} : { column }), ...(plan.limit === undefined ? {} : { limit: plan.limit }), lines, total, ...(next === undefined ? {} : { next }) } },
    { kind: "quote", block: plan.source, offset: start, end },
    ...references,
  ]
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

const paged = (args: Readonly<Record<string, Json>>): boolean => args["offset"] !== undefined || args["limit"] !== undefined || args["column"] !== undefined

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
    if (call?.tool !== "load" || !CanonicalCodec.isRecord(call.args) || !paged(call.args)) return current
    const source = Resolver.recorded(call.args["from"], graph.parents(request.address))
    if (source === undefined) return current
    current = source
  }
  return current
}

/** The recorded spelling of `from`: a designation becomes its address; a
 * path under a binding keeps its labels behind the binding's address. */
const recordedFrom = (memory: Memory, graph: Graph, from: string, isPaged: boolean, spelling: Spelling): string => {
  const whole = spelling.resolve(from)
  if (whole !== undefined) return spelling.addressOf(isPaged ? pageSource(memory, graph, whole) : whole)
  for (let cut = from.lastIndexOf("/"); cut > 0; cut = from.lastIndexOf("/", cut - 1)) {
    const root = spelling.resolve(from.slice(0, cut))
    if (root !== undefined) return `${spelling.addressOf(root)}${from.slice(cut)}`
  }
  return from
}

/** THE FRAME IS A FUTURE: a frame entry's value is its return — the head
 * the return carried, read as any value is; in flight there is nothing to
 * read yet, and the receipt says how the value arrives (a parent once
 * loaded six in-flight entries, read six `{"ok":true}`, took its own
 * receipts for the returned heads and polled them for forty cycles). The
 * return is looked for on the loading line — the one place it lands. */
const frameFuture = (memory: Memory, graph: Graph, output: Block, point: Address): Readonly<{ head?: Address }> | undefined => {
  const entry = memory.get(point)
  if (entry === undefined || frameCallOf(memory, graph, entry) === undefined) return undefined
  for (const block of lineageAt(memory, graph, output.address).blocks) {
    const head = childHeadOf(block.body)
    if (head !== undefined && frameOf(memory, graph, head)?.equals(point) === true) return { head }
  }
  return {}
}

const readFuture = (memory: Memory, graph: Graph, plan: ReadPlan, future: Readonly<{ head?: Address }>, addresses: Resolver, page: number): Content => {
  const frame = addresses.addressOf(plan.point)
  if (future.head === undefined) {
    return [
      { kind: "json", value: { ok: true, frame, state: "in flight" } },
      { kind: "text", text: `frame ${frame} is in flight: its value is its return, which lands on this line as \`frame ${frame} returned head …\` and wakes this frame — nothing to read yet; a call-free output waits for it` },
    ]
  }
  const source = plan.offset === undefined ? future.head : pageSource(memory, graph, transportedValue(memory, future.head))
  const [status, ...rest] = read(memory, { ...plan, point: future.head, source }, page)
  const stated = status?.kind === "json" && CanonicalCodec.isRecord(status.value) ? status.value : { ok: true }
  return [{ kind: "json", value: { ...stated, frame, returned: addresses.addressOf(future.head) } }, ...rest]
}

export const loadInstruction = (memory: Memory, graph: Graph): Instruction => ({
  validate: (args, addresses) => {
    readPlan(memory, graph, args, addresses)
  },
  relocate: (args, spelling) => {
    const relocated: Record<string, Json> = { ...args }
    const from = relocated["from"]
    if (typeof from === "string") relocated["from"] = recordedFrom(memory, graph, from, paged(relocated), spelling)
    return relocated
  },
  references: (args, addresses) => {
    if (!CanonicalCodec.isRecord(args)) return addresses.references(args)
    try {
      const plan = readPlan(memory, graph, args, addresses)
      return Address.unique([plan.root, plan.point, plan.source])
    } catch {
      // A malformed call still becomes an observable slot fault. Recording
      // that request must not execute its selector a second time and abort
      // the whole model transition; retain only operands that already
      // resolve independently of the rejected operation.
      return addresses.references(args["from"] === undefined ? [] : [args["from"]])
    }
  },
  execute: (args, addresses, output, page) => {
    const plan = readPlan(memory, graph, args, addresses)
    const future = frameFuture(memory, graph, output, plan.point)
    return future === undefined ? read(memory, plan, page) : readFuture(memory, graph, plan, future, addresses, page)
  },
})
