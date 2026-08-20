import type { Hash, Json } from "./hash.ts"
import { canonicalBytes, isCanonicalAddress, isJsonRecord, mintHash, textOfBytes } from "./hash.ts"

/**
 * The record format (§3): four fields, no fifth. A block's id IS its tape
 * address — identity is minted by the write, never supplied. The medium
 * knows no processes: a record carries no owner, only its place in the
 * graph. Unknown body kinds are inert: the tape reads forward-compatibly.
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

/** THE BUNDLE (VLIW, not superscalar): the SEAT declares parallel
 * service requests — the machine never invents parallelism. Arity one
 * spells `call` (the standing grammar); arity above one spells `calls`,
 * and ISSUE ORDER IS THE LAW: pairs land on the chain in the bundle's
 * own order, each result naming its slot by `at`. Handlers only read
 * (§10.5), so execution may overlap; effects retire in order. */
export type Completion = Readonly<{
  stop: "halt" | "trap" | "watchdog" | "policy"
  content: Content
  call?: Call
  calls?: readonly Call[]
}>

/** The one reader of a completion's service requests — single `call`
 * and bundle `calls` meet here; no consumer branches on the spelling. */
export const callsOf = (completion: Completion): readonly Call[] =>
  completion.calls ?? (completion.call === undefined ? [] : [completion.call])

export type Body =
  | Readonly<{ kind: "input"; content: Content }> // the world spoke — the activation
  | Readonly<{ kind: "data"; content: Content }> // standing data — inert until fetched
  | Readonly<{ kind: "output"; completion: Completion }>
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

/** A block before the tape mints its identity — the same shape, minus id. */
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
    case "data":
      return isContent(body["content"])
    case "output": {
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
    return undefined // not a record — byte-plane material stays inert to the fold
  }
  if (!isJsonRecord(value)) return undefined
  const parents = value["parents"]
  const body = value["body"]
  const provenance = value["provenance"]
  if (!Array.isArray(parents) || !isJsonRecord(body)) return undefined
  if (typeof provenance !== "string" || !PROVENANCES.includes(provenance)) return undefined
  if (typeof body["kind"] !== "string" || !wellFormed(body)) return undefined
  const pins: Hash[] = []
  for (const parent of parents) {
    // a record spells its addresses canonically or it is not a record
    if (!isCanonicalAddress(parent)) return undefined
    pins.push(parent)
  }
  return {
    id,
    parents: pins,
    body: body as unknown as Body,
    provenance: provenance as Provenance,
  }
}

/**
 * The exposure law (§3): every typed address a body names is a direct
 * parent, so the graph carries data flow and a closure is a subgraph.
 */
const exposedHashes = (body: Body): readonly Hash[] => {
  const out: Hash[] = []
  const push = (text: string | undefined): void => {
    if (isCanonicalAddress(text) && !out.includes(text)) out.push(text)
  }
  const pushContent = (content: Content): void => {
    for (const part of content) if (part.kind === "block") push(part.block as string)
  }
  switch (body.kind) {
    case "input":
    case "data":
      pushContent(body.content)
      break
    case "output":
      pushContent(body.completion.content)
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

/** The manifest reader — the tree convention's one spelling, load-bearing
 * for path resolution: a standing data record whose json part carries
 * { tree: { name: address } }, or nothing. The addresses inside are
 * canonical or the record would not have decoded. */
export const manifestOf = (body: Body): Readonly<{ [name: string]: string }> | undefined => {
  if (body.kind !== "data") return undefined
  for (const part of body.content) {
    if (part.kind !== "json" || !isJsonRecord(part.value)) continue
    const tree = part.value["tree"]
    if (isJsonRecord(tree)) return tree as { [name: string]: string }
  }
  return undefined
}

/** The manifest's segment law, spelled once beside its reader: a tree
 * names children by single path segments — anything else is a record
 * trying to walk out of its directory. The composer refuses to write
 * one, the reader refuses to follow one, and every door that lands a
 * NAME inside a directory (the ring's place, the file door) guards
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

/** The record reader, spelled once: the FIRST json part of a content,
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
 * everything the body exposes — no draft composes its parents by hand, so
 * the closure law cannot be violated at any seam.
 */
export const draftOf = (body: Body, provenance: Provenance, ...leads: readonly Hash[]): Draft => {
  const parents: Hash[] = []
  for (const held of [...leads, ...exposedHashes(body)]) {
    if (!parents.includes(held)) parents.push(held)
  }
  return { parents, body, provenance }
}

/** The §3 pair of a call, spelled once: a result draft whose first
 * parent extends the trace — the call itself for a lone pair (the
 * exposure law lays it), or the bundle's prior pair when `lead` names
 * one; `at` marks the answered slot of a bundle. One composer, whoever
 * pairs — the step, recovery, or a close. */
export const pairOf = (call: Hash, content: Content, slot?: Readonly<{ at: number; lead: Hash }>): Draft =>
  slot === undefined
    ? draftOf({ kind: "result", call, content }, "processor")
    : draftOf({ kind: "result", call, content, ...(slot.at === 0 ? {} : { at: slot.at }) }, "processor", slot.lead)

/** An address is a function of content alone (§2.1): a draft's identity
 * mints before it lands — closures and atomic pairs spell themselves
 * ahead of the tape. */
export const idOf = (draft: Draft): Hash => mintHash(encodeDraft(draft))

/** The closure law, spelled once (§8): a bundle is ONE closure — one
 * root, the record no other record in the bundle names as a parent; the
 * rest stand beneath it. The door refuses any other shape, and a peer's
 * root is the signature record that attests the bundle. Answers the
 * roots' positions, so a refusal can name them. */
export const rootsOf = (drafts: readonly Draft[]): readonly number[] => {
  const named = new Set<string>()
  for (const draft of drafts) for (const parent of draft.parents) named.add(parent as string)
  return drafts.flatMap((draft, at) => (named.has(idOf(draft) as string) ? [] : [at]))
}

/** The edges a record lays onto the TAPE: every parent but a
 * descriptor's blob, which points into the byte plane — a payload
 * present, or dead (§9: the descriptor stands as its tombstone). A
 * landing requires exactly these to stand. */
export const tapeEdges = (draft: Draft): readonly Hash[] => {
  const body = draft.body
  return body.kind === "bytes" ? draft.parents.filter((parent) => parent !== body.blob) : draft.parents
}
