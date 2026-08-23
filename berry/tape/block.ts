import type { Hash, Json } from "./hash.ts"
import { canonicalBytes, isHash, isJsonRecord, hashOf, textOfBytes } from "./hash.ts"

/**
 * The record format: three fields, no fourth — `{ parents, body,
 * provenance }`. A block's id IS its tape address — identity is assigned
 * by the write, never supplied (M1). The medium knows no processes: its
 * own fold reads no owner. Unknown body kinds are inert: the tape reads
 * forward-compatibly.
 *
 * THE TAG. Every record of a computation — input, output, result — names
 * the computation it belongs to in `tag`: the value of the processor's
 * `tag` register — the field and the register share one name, as the
 * memory and the CPU share one address bus (the ASID: stamped, compared
 * for equality, never interpreted by the processor; the monitor reads it
 * as a pid; its value is the address of the block that spawned the
 * computation — the monitor's spawn block, or the genesis block before
 * a monitor exists). It is mandatory — attribution is never derived from
 * tape order, because the tape has no order to read (M4) — and it is a
 * typed address, therefore a parent by the closure law.
 *
 * THE REGISTERS RIDE THE RECORD. An output record — the step's record —
 * carries the register file the step compiled under: `base` (the window's
 * cursor), `env` (the executor's environment — the record holding the
 * state it carries across moves, when it set one) and, under a closed
 * call, `frame` (the call record that is the current continuation). With
 * the record itself as the head and `tag` as the computation, a record IS
 * the register file — registers as nodes (Rep): the snapshot of a
 * computation is one name, its head; restore reads it. All are typed
 * addresses and therefore parents by the closure law.
 *
 * LEAVES. A large payload is a chunk tree: its bytes are cut into leaf
 * blocks (raw bytes under the same address law, held by the leaf store)
 * and a `bytes` descriptor names them in order. The leaves are parents
 * (closure law), so a descriptor can only be appended when every leaf
 * stands (M3) — there is no tombstone.
 */

/** The name of a tool as the model calls it. */
export type ToolName = string

export type Part =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Hash }>

export type Content = readonly Part[]

/** Who authored the block: the compute organ, the machine itself, the world
 * through a port, or an external process. */
export type Provenance = "model" | "processor" | "monitor" | "world" | "process"

export type Call = Readonly<{ tool: ToolName; args: Json }>

/** THE BUNDLE (VLIW, not superscalar): the MODEL declares parallel
 * service requests — the machine never invents parallelism. Arity one
 * writes `call` (the lone-call grammar); arity above one writes `calls`,
 * and ISSUE ORDER IS THE LAW: pairs commit on the chain in the bundle's
 * own order, each result naming its slot by `at`. */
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

/** The one writer of the notation — arity one writes `call`, arity above
 * one writes `calls`, none writes neither; whoever composes a completion
 * (the step's record, the wire's reader) spells it here. */
export const completionOf = (stop: Completion["stop"], content: Content, calls: readonly Call[]): Completion =>
  calls.length === 0 ? { stop, content } : calls.length === 1 ? { stop, content, call: calls[0] as Call } : { stop, content, calls }

/** One leaf of a chunk tree: its address and its length in bytes. */
export type Chunk = Readonly<{ leaf: Hash; size: number }>

export type Body =
  /** the world spoke — the activation; `tag` = the computation it is delivered to */
  | Readonly<{ kind: "input"; content: Content; tag: Hash }>
  /** stored data — inert until fetched; extensional, no tag */
  | Readonly<{ kind: "data"; content: Content }>
  /** the model spoke — the step's record; `tag` = the computation's tag; `base` = the window cursor, `env` = the executor's environment record (its state), `frame` = the current call record — the register file the step compiled under */
  | Readonly<{ kind: "output"; completion: Completion; tag: Hash; base: Hash; frame?: Hash; env?: Hash }>
  /** a service's answer, paired through `call`; `at` names the answered slot of a bundle (absent = 0) */
  | Readonly<{ kind: "result"; call: Hash; content: Content; at?: number; tag: Hash }>
  /** a chunk-tree descriptor: the payload's bytes are the concatenation of its leaves, in order */
  | Readonly<{ kind: "bytes"; mediaType: string; size: number; chunks: readonly Chunk[] }>

export type Block = Readonly<{
  id: Hash
  parents: readonly Hash[]
  body: Body
  provenance: Provenance
}>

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
    if (part["kind"] === "block") return isHash(part["block"])
    return false
  })

const STOPS: readonly string[] = ["halt", "trap", "watchdog", "policy"]

const isCall = (value: Json | undefined): boolean => isJsonRecord(value) && typeof value["tool"] === "string" && "args" in value

const isChunks = (value: Json | undefined): value is readonly Chunk[] =>
  Array.isArray(value) &&
  value.every((held) => isJsonRecord(held) && isHash(held["leaf"]) && typeof held["size"] === "number" && Number.isInteger(held["size"]) && (held["size"] as number) >= 0)

/** Known kinds decode totally — a junk record can never crash a fold;
 * unknown kinds pass through inert (forward compatibility). */
const wellFormed = (body: { [key: string]: Json }): boolean => {
  switch (body["kind"]) {
    case "input":
      return isContent(body["content"]) && isHash(body["tag"])
    case "data":
      return isContent(body["content"])
    case "output": {
      if (!isHash(body["tag"]) || !isHash(body["base"])) return false
      if (body["frame"] !== undefined && !isHash(body["frame"])) return false
      if (body["env"] !== undefined && !isHash(body["env"])) return false
      const completion = body["completion"]
      if (!isJsonRecord(completion)) return false
      if (typeof completion["stop"] !== "string" || !STOPS.includes(completion["stop"])) return false
      if (!isContent(completion["content"])) return false
      if (completion["call"] !== undefined && !isCall(completion["call"])) return false
      const calls = completion["calls"]
      return calls === undefined || (Array.isArray(calls) && calls.every((held) => isCall(held)))
    }
    case "result":
      return isHash(body["call"]) && isContent(body["content"]) && (body["at"] === undefined || typeof body["at"] === "number") && isHash(body["tag"])
    case "bytes":
      return typeof body["mediaType"] === "string" && typeof body["size"] === "number" && isChunks(body["chunks"])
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
    return undefined // not a record — leaf bytes stay inert to every fold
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
    if (!isHash(parent)) return undefined
    edges.push(parent)
  }
  return {
    id,
    parents: edges,
    body: body as unknown as Body,
    provenance: provenance as Provenance,
  }
}

/** The typed edges content itself names. */
const blockAddressesOf = (content: Content): readonly Hash[] => {
  const out: Hash[] = []
  for (const part of content) if (part.kind === "block" && !out.includes(part.block)) out.push(part.block)
  return out
}

/** The leaves of a chunk-tree descriptor, in order; empty for other bodies. */
export const leavesOf = (body: Body): readonly Hash[] => (body.kind === "bytes" ? body.chunks.map((chunk) => chunk.leaf) : [])

/**
 * THE REFERENTIAL CLOSURE LAW: every typed address a body names is a
 * direct parent — block parts, a result's `call`, the `tag`, the `base`,
 * the `frame`, a descriptor's leaves — so the graph carries data flow and a closure is a
 * subgraph, and M3 can hold every named thing to stand.
 */
const referencedAddresses = (body: Body): readonly Hash[] => {
  const out: Hash[] = []
  const push = (address: Hash): void => {
    if (!out.includes(address)) out.push(address)
  }
  const pushContent = (content: Content): void => {
    for (const address of blockAddressesOf(content)) push(address)
  }
  switch (body.kind) {
    case "input":
      pushContent(body.content)
      push(body.tag)
      break
    case "data":
      pushContent(body.content)
      break
    case "output":
      pushContent(body.completion.content)
      push(body.tag)
      push(body.base)
      if (body.frame !== undefined) push(body.frame)
      if (body.env !== undefined) push(body.env)
      break
    case "result":
      push(body.call)
      pushContent(body.content)
      push(body.tag)
      break
    case "bytes":
      for (const leaf of leavesOf(body)) push(leaf)
      break
  }
  return out
}

/** The one content reader: what a body offers as content. */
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

/** The record reader, stated once: the FIRST json part of a content, when
 * its value is a record. */
export const recordOfContent = (content: Content): { readonly [key: string]: Json } | undefined => {
  const part = content.find((held) => held.kind === "json")
  return part?.kind === "json" && isJsonRecord(part.value) ? part.value : undefined
}

/**
 * THE ONE PARENT RULE: parents are the leading trace/base edges plus
 * everything the body references — no draft composes its parents by hand,
 * so the closure law cannot be violated at any seam.
 */
export const draftOf = (body: Body, provenance: Provenance, ...leads: readonly Hash[]): Draft => {
  const parents: Hash[] = []
  for (const held of [...leads, ...referencedAddresses(body)]) {
    if (!parents.includes(held)) parents.push(held)
  }
  return { parents, body, provenance }
}

/** The pair of a call, stated once: a result draft whose first parent
 * extends the trace — the call itself for a lone pair, or the bundle's
 * prior pair when `lead` names one; `at` marks the answered slot. One
 * composer, whoever pairs — the step, recovery, or a close. */
export const resultOf = (call: Hash, tag: Hash, content: Content, slot?: Readonly<{ at: number; lead: Hash }>): Draft =>
  slot === undefined
    ? draftOf({ kind: "result", call, content, tag }, "processor")
    : draftOf({ kind: "result", call, content, tag, ...(slot.at === 0 ? {} : { at: slot.at }) }, "processor", slot.lead)

/** The machine's own boundary output: an external counter expired — the
 * budget's, the operator's — standing on the head it ends, wearing the
 * registers of the cut computation. One composer, whoever cuts. */
export const watchdogOf = (content: Content, provenance: Provenance, registers: Readonly<{ head: Hash; tag: Hash; base: Hash; frame?: Hash | undefined; env?: Hash | undefined }>): Draft =>
  draftOf(
    { kind: "output", completion: { stop: "watchdog", content }, tag: registers.tag, base: registers.base, ...(registers.frame === undefined ? {} : { frame: registers.frame }), ...(registers.env === undefined ? {} : { env: registers.env }) },
    provenance,
    registers.head,
  )

/** An address is a function of content alone: a draft's identity assigns
 * before it commits — closures and atomic pairs write themselves ahead of
 * the tape. */
export const idOf = (draft: Draft): Hash => hashOf("record", encodeDraft(draft))
