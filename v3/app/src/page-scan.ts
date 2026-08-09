/**
 * ONE WALK OF EVERYTHING A PAGE HOLDS.
 *
 * A record reaches a surface wrapped: the trajectory holds the machine's
 * landing, the landing references the record, the record may reference the
 * blob that is the actual artifact — and an accepted input waits in the
 * queue before any of that. Three scans (the act fold, the reported-screen
 * set, the newest-screen face) each hand-rolled this walk, and each was one
 * wrapper short somewhere: the "same bug, one wrapper deeper" class came
 * from exactly this seam, twice in one day.
 *
 * So the walk is a PRIMITIVE. Every law that needs "each record this page
 * holds, wherever it stands" reads this one, and transparency is
 * implemented once. Yielded in record order — trajectory first, then the
 * queue — with `at` as the fold's clock: the position of the trajectory
 * record that brought it, queue entries after every landed one.
 */
import { type BlockView, type HeadPage } from "./api.ts"
import { type JsonValue, isObject } from "./json.ts"

/** Block-part references of a message block: a landed input references the
 * enqueued block the surface may already know as its own pending send. */
export const blockPartRefs = (block: BlockView): readonly string[] => {
  if (block.type !== "message" || !isObject(block.payload)) return []
  const parts = block.payload["parts"]
  if (!Array.isArray(parts)) return []
  const refs: string[] = []
  for (const part of parts) {
    if (isObject(part) && part["kind"] === "block" && typeof part["block"] === "string") refs.push(part["block"])
  }
  return refs
}

/** The one block a process record carries, when it carries one: the
 * artifact the process produced. */
const processPartRef = (block: BlockView): string | undefined => {
  if (block.type !== "process" || !isObject(block.payload)) return undefined
  const part = block.payload["part"]
  return isObject(part) && part["kind"] === "block" && typeof part["block"] === "string" ? part["block"] : undefined
}

export type Held = Readonly<{
  id: string
  block: BlockView
  /** The fold's clock: the trajectory position that brought this record;
   * queue entries count on after the last landed one. */
  at: number
  /** WHO CARRIES this record into the page: the role of the trajectory
   * record at the root of its reference chain ("user", "assistant",
   * "tool_result", "tool_call", "process", …), or "queued" for an accepted
   * input whose block the page does not link. Transport is not
   * delivery: a live tape watched an imported entry blob — carried only
   * by its import's tool result — stand up as the newest screen, render
   * naked without its siblings, and fire a false fault at an author who
   * was mid-delivery. */
  carrier: string
}>

/** Carriage is bounded: landing → message → process → blob is the deepest
 * lawful chain, and a cycle in a hostile payload must not hang the glass. */
const MAX_DEPTH = 4

/** The carrier role of a chain's ROOT record: a message speaks its role,
 * anything else its type. */
const carrierOf = (block: BlockView): string => {
  if (block.type === "message" && isObject(block.payload) && typeof block.payload["role"] === "string") {
    return block.payload["role"]
  }
  return block.type
}

export const heldRecords = (page: HeadPage): readonly Held[] => {
  const held: Held[] = []
  const seen = new Set<string>()
  const consider = (id: string, at: number, carrier: string, depth: number): void => {
    if (depth > MAX_DEPTH || seen.has(id)) return
    const block = page.linked[id]
    if (block === undefined) return
    seen.add(id)
    held.push({ id, block, at, carrier })
    for (const inner of blockPartRefs(block)) consider(inner, at, carrier, depth + 1)
    const carried = processPartRef(block)
    if (carried !== undefined) consider(carried, at, carrier, depth + 1)
  }
  let at = 0
  for (const block of page.trajectory) {
    seen.add(block.id)
    const carrier = carrierOf(block)
    held.push({ id: block.id, block, at, carrier })
    for (const id of blockPartRefs(block)) consider(id, at, carrier, 1)
    const carried = processPartRef(block)
    if (carried !== undefined) consider(carried, at, carrier, 1)
    at += 1
  }
  for (const id of page.head.inputQueue) {
    const root = page.linked[id]
    consider(id, at, root === undefined ? "queued" : carrierOf(root), 0)
    at += 1
  }
  return held
}

/** The JSON values a held message speaks in its own parts — the shape the
 * fold, the report set and the event readers all consume. */
export const spokenJson = (block: BlockView): readonly Readonly<{ [key: string]: JsonValue }>[] => {
  if (block.type !== "message" || !isObject(block.payload)) return []
  const parts = block.payload["parts"]
  if (!Array.isArray(parts)) return []
  const values: Readonly<{ [key: string]: JsonValue }>[] = []
  for (const part of parts) {
    if (isObject(part) && part["kind"] === "json" && isObject(part["value"])) values.push(part["value"])
  }
  return values
}
