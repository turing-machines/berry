import type { Hash, Json } from "./hash.ts"
import { canonicalBytes, isCanonicalAddress, isJsonRecord, addressOf, textOfBytes } from "./hash.ts"

/**
 * The record format (§3): four fields, no fifth. A block's id IS its tape
 * address — identity is assigned by the write, never supplied. The medium
 * knows no processes: its own fold reads no owner — the spawn tag a body
 * may carry is the processor's attribution notation, inert to every
 * derivation of the medium itself. Unknown body kinds are inert: the tape
 * reads forward-compatibly.
 */

export type Name = string

export type Part =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Hash }>

export type Content = readonly Part[]

/** Who authored the block: the compute organ, the machine itself, the world
 * through a port, or an external process. */
export type Provenance = "model" | "processor" | "monitor" | "world" | "process"

export type Call = Readonly<{ tool: Name; args: Json }>

/** THE BUNDLE (VLIW, not superscalar): the MODEL declares parallel
 * service requests — the machine never invents parallelism. Arity one
 * writes `call` (the lone-call grammar); arity above one writes `calls`,
 * and ISSUE ORDER IS THE LAW: pairs commit on the chain in the bundle's
 * own order, each result naming its slot by `at`. Handlers only read
 * (§10.5), so execution may overlap; effects retire in order. */
export type Completion = Readonly<{
  stop: "halt" | "trap" | "watchdog" | "policy"
  content: Content
  call?: Call
  calls?: readonly Call[]
}>

/** The one reader of a completion's service requests — single `call`
 * and bundle `calls` meet here; no consumer branches on the notation. */
export const callsOf = (completion: Completion): readonly Call[] =>
  completion.calls ?? (completion.call === undefined ? [] : [completion.call])

export type Body =
  /** `spawn` on an input or output is the CONTEXT TAG (Tomasulo's tag, the
   * TLB's ASID): the spawn call of the context the record belongs to —
   * written when contexts interleave on one tape, because tape order then
   * no longer encodes attribution. Absent = the untagged stream (the base
   * context, or a segment the seam law attributes). Additive — old readers
   * pass it through whole (§3 forward compatibility) — and, like every
   * typed address a body names, a parent by the closure law. */
  | Readonly<{ kind: "input"; content: Content; spawn?: Hash }> // the world spoke — the activation
  | Readonly<{ kind: "data"; content: Content }> // stored data — inert until fetched
  | Readonly<{ kind: "output"; completion: Completion; spawn?: Hash }>
  /** `at` names the answered slot of a BUNDLE (absent = 0): additive —
   * old readers pass it through whole (§3 forward compatibility). */
  | Readonly<{ kind: "result"; call: Hash; content: Content; at?: number }>
  | Readonly<{ kind: "bytes"; blob: Hash; mediaType: string; size: number }>

export type Block = Readonly<{
  id: Hash
  parents: readonly Hash[]
  body: Body
  provenance: Provenance
}>

/** The trace-bearing kinds, one statement (§3, §8): what the endpoint's page
 * shows, and what never travels to another machine — a trace record
 * enters a tape only through its own tool call; stored data and
 * descriptors are the exchangeable rest. */
export const TRACE_KINDS: readonly string[] = ["input", "output", "result"]

/** A block before the tape assigns its identity — the same shape, minus id. */
export type Draft = Omit<Block, "id">

export const encodeDraft = (draft: Draft): Uint8Array =>
  canonicalBytes({
    parents: draft.parents as unknown as Json,
    body: draft.body as unknown as Json,
    provenance: draft.provenance,
  })

const isContent = (value: Json | undefined): value is Content =>
  Array.isArray(value) &&
  value.every((part) => {
    if (!isJsonRecord(part)) return false
    if (part["kind"] === "text") return typeof part["text"] === "string"
    if (part["kind"] === "json") return "value" in part
    if (part["kind"] === "block") return isCanonicalAddress(part["block"])
    return false
  })

const STOPS: readonly string[] = ["halt", "trap", "watchdog", "policy"]

/** Known kinds decode totally — a junk record can never crash a fold;
 * unknown kinds pass through inert (§3 forward compatibility). */
const wellFormed = (body: { [key: string]: Json }): boolean => {
  switch (body["kind"]) {
    case "input":
      return isContent(body["content"]) && (body["spawn"] === undefined || isCanonicalAddress(body["spawn"]))
    case "data":
      return isContent(body["content"])
    case "output": {
      if (body["spawn"] !== undefined && !isCanonicalAddress(body["spawn"])) return false
      const completion = body["completion"]
      if (!isJsonRecord(completion)) return false
      if (typeof completion["stop"] !== "string" || !STOPS.includes(completion["stop"])) return false
      if (!isContent(completion["content"])) return false
      const call = completion["call"]
      if (call !== undefined && !(isJsonRecord(call) && typeof call["tool"] === "string")) return false
      const calls = completion["calls"]
      return calls === undefined || (Array.isArray(calls) && calls.every((held) => isJsonRecord(held) && typeof held["tool"] === "string"))
    }
    case "result":
      return isCanonicalAddress(body["call"]) && isContent(body["content"]) && (body["at"] === undefined || typeof body["at"] === "number")
    case "bytes":
      return isCanonicalAddress(body["blob"]) && typeof body["mediaType"] === "string" && typeof body["size"] === "number"
    default:
      return true // unknown kinds are inert
  }
}

const PROVENANCES: readonly string[] = ["model", "processor", "monitor", "world", "process"]

export const decodeBlock = (id: Hash, bytes: Uint8Array): Block | undefined => {
  let value: Json
  try {
    value = JSON.parse(textOfBytes(bytes)) as Json
  } catch {
    return undefined // not a record — byte-blob store material stays inert to the fold
  }
  if (!isJsonRecord(value)) return undefined
  const parents = value["parents"]
  const body = value["body"]
  const provenance = value["provenance"]
  if (!Array.isArray(parents) || !isJsonRecord(body)) return undefined
  if (typeof provenance !== "string" || !PROVENANCES.includes(provenance)) return undefined
  if (typeof body["kind"] !== "string" || !wellFormed(body)) return undefined
  const edges: Hash[] = []
  for (const parent of parents) {
    // a record writes its addresses canonically or it is not a record
    if (!isCanonicalAddress(parent)) return undefined
    edges.push(parent)
  }
  return {
    id,
    parents: edges,
    body: body as unknown as Body,
    provenance: provenance as Provenance,
  }
}

/**
 * The referential closure law (§3): every typed address a body names is a direct
 * parent, so the graph carries data flow and a closure is a subgraph.
 */
/** The typed edges content itself names — unlike a record's parent list this
 * excludes trace leads, result pairing and blob-store keys. Retention uses
 * this view so a referencing record preserves its targets without retaining
 * the chain on which it was committed. */
export const blockAddressesOf = (content: Content): readonly Hash[] => {
  const out: Hash[] = []
  for (const part of content) if (part.kind === "block" && !out.includes(part.block)) out.push(part.block)
  return out
}

const referencedAddresses = (body: Body): readonly Hash[] => {
  const out: Hash[] = []
  const push = (text: string | undefined): void => {
    if (isCanonicalAddress(text) && !out.includes(text)) out.push(text)
  }
  const pushContent = (content: Content): void => {
    for (const address of blockAddressesOf(content)) push(address as string)
  }
  switch (body.kind) {
    case "input":
      pushContent(body.content)
      push(body.spawn as string | undefined)
      break
    case "data":
      pushContent(body.content)
      break
    case "output":
      pushContent(body.completion.content)
      push(body.spawn as string | undefined)
      break
    case "result":
      push(body.call as string)
      pushContent(body.content)
      break
    case "bytes":
      push(body.blob as string)
      break
  }
  return out
}

/** The manifest reader — the tree convention's one statement, load-bearing
 * for path resolution: a stored data record whose json part carries
 * { tree: { name: address } }, or nothing. The addresses inside are
 * canonical or the record would not have decoded. */
export const manifestOf = (body: Body): Readonly<{ [name: string]: string }> | undefined => {
  if (body.kind !== "data") return undefined
  const typedTargets = new Set(blockAddressesOf(body.content))
  for (const part of body.content) {
    if (part.kind !== "json" || !isJsonRecord(part.value)) continue
    const tree = part.value["tree"]
    if (!isJsonRecord(tree)) continue
    const manifest: { [name: string]: string } = {}
    for (const [name, target] of Object.entries(tree)) {
      if (!plainSegment(name) || !isCanonicalAddress(target) || !typedTargets.has(target)) return undefined
      manifest[name] = target
    }
    return manifest
  }
  return undefined
}

/** The manifest's segment law, stated once beside its reader: a tree
 * names children by single path segments — anything else is a record
 * trying to walk out of its directory. The composer refuses to write
 * one, the reader refuses to follow one, and every endpoint that commits a
 * NAME inside a directory (the workspace's place, the file endpoint) guards
 * through here — the filesystem is a different machine's memory, and
 * a name that walks out of its folder is the one class of name it
 * must never take. */
export const plainSegment = (name: string): boolean =>
  name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\")

/** The one content reader: what a body offers as content. Every consumer —
 * the compiler, the load instruction — reads through here; a second
 * extraction would drift. */
export const contentOfBody = (body: Body): Content => {
  switch (body.kind) {
    case "input":
    case "data":
      return body.content
    case "output":
      return body.completion.content
    case "result":
      return body.content
    default:
      return []
  }
}

/** The record reader, stated once: the FIRST json part of a content,
 * when its value is a record — the convention every structured reader
 * (the fold's close check, the monitor's frames, the session derivation)
 * follows; a leading non-record json part answers nothing. */
export const recordOfContent = (content: Content): { readonly [key: string]: Json } | undefined => {
  const part = content.find((held) => held.kind === "json")
  return part?.kind === "json" && isJsonRecord(part.value) ? part.value : undefined
}

/** The one text reader: a body's text parts, joined. Tree leaves and
 * pinned name records read through here — a second joining would drift. */
export const textOfBody = (body: Body): string =>
  contentOfBody(body)
    .filter((part): part is Extract<Part, { kind: "text" }> => part.kind === "text")
    .map((part) => part.text)
    .join("")

/**
 * THE ONE PARENT RULE (§3): parents are the leading trace/base edges plus
 * everything the body references — no draft composes its parents by hand, so
 * the closure law cannot be violated at any seam.
 */
export const draftOf = (body: Body, provenance: Provenance, ...leads: readonly Hash[]): Draft => {
  const parents: Hash[] = []
  for (const held of [...leads, ...referencedAddresses(body)]) {
    if (!parents.includes(held)) parents.push(held)
  }
  return { parents, body, provenance }
}

/** The §3 pair of a call, stated once: a result draft whose first
 * parent extends the trace — the call itself for a lone pair (the
 * referential closure law lays it), or the bundle's prior pair when `lead` names
 * one; `at` marks the answered slot of a bundle. One composer, whoever
 * pairs — the step, recovery, or a close. */
export const resultOf = (call: Hash, content: Content, slot?: Readonly<{ at: number; lead: Hash }>): Draft =>
  slot === undefined
    ? draftOf({ kind: "result", call, content }, "processor")
    : draftOf({ kind: "result", call, content, ...(slot.at === 0 ? {} : { at: slot.at }) }, "processor", slot.lead)

/** The machine's own boundary output (§4 watchdog: an external counter
 * expired — the budget's, the window's, the operator's): a watchdog output
 * carrying the fault that states why, standing on the tip it ends and
 * consuming the inputs it answers (the console interrupt's). One composer;
 * three hands may cut a turn, and provenance tells them apart. `spawn`
 * tags the cut turn's context — a preemption of a parallel thread wears
 * that thread's tag like any of its outputs. */
export const watchdogOf = (content: Content, provenance: Provenance, tip: Hash | undefined, consumed: readonly Hash[] = [], spawn?: Hash): Draft =>
  draftOf({ kind: "output", completion: { stop: "watchdog", content }, ...(spawn === undefined ? {} : { spawn }) }, provenance, ...(tip === undefined ? [] : [tip]), ...consumed)

/** An address is a function of content alone (§2.1): a draft's identity
 * assigns before it commits — closures and atomic pairs write themselves
 * ahead of the tape. */
export const idOf = (draft: Draft): Hash => addressOf(encodeDraft(draft))
