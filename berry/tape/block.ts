import type { Hash, Json } from "./hash.ts"
import { canonicalBytes, isCanonicalAddress, mintHash, textOfBytes } from "./hash.ts"

/**
 * The record format (§3): five fields, no sixth. A block's id IS its tape
 * address — identity is minted by the write, never supplied. Unknown body
 * kinds are inert: the tape reads forward-compatibly.
 */

export type HeadId = string & { readonly __mint: "head" }
export type Name = string

/** §7: the machine's namespaces are reserved. Standing data lands on the
 * never-booted seed head — booting it would flood a trace with every
 * placed record, so every boot door refuses the namespace through this
 * one spelling. */
export const SEED_HEAD = "seed" as HeadId
export const reservedHead = (name: string): boolean => name === (SEED_HEAD as string) || name.startsWith(`${SEED_HEAD}/`)

export type Part =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Hash }>

export type Content = readonly Part[]

/** Who authored the block: the compute organ, the machine itself, the world
 * through a port, or an external process. */
export type Provenance = "model" | "machine" | "world" | "process"

export type Completion = Readonly<{
  stop: "halt" | "trap" | "watchdog" | "policy"
  content: Content
  call?: Readonly<{ tool: Name; args: Json }>
}>

export type Body =
  | Readonly<{ kind: "input"; content: Content }>
  | Readonly<{ kind: "output"; completion: Completion }>
  | Readonly<{ kind: "result"; call: Hash; content: Content }>
  | Readonly<{ kind: "boot"; bindings: Readonly<{ [name: string]: string }>; config: BootConfig }>
  | Readonly<{ kind: "bytes"; blob: Hash; mediaType: string; size: number }>

export type BootConfig = Readonly<{
  system?: Hash
  model?: Hash
  after?: Hash
  tools?: readonly Name[]
}>

/** The reserved names (§7): they configure, they never bind. The pins take
 * a block address; `tools` takes a mask of instruction names. One spelling —
 * the fold, the validator and the instructions all read this set. */
export const CONFIG_PINS = ["system", "model", "after"] as const
export const CONFIG_NAMES: readonly Name[] = [...CONFIG_PINS, "tools"]

export type Block = Readonly<{
  id: Hash
  head: HeadId
  parents: readonly Hash[]
  body: Body
  provenance: Provenance
}>

/** A block before the tape mints its identity — the same shape, minus id. */
export type Draft = Omit<Block, "id">

export const encodeDraft = (draft: Draft): Uint8Array =>
  canonicalBytes({
    head: draft.head as string,
    parents: draft.parents as unknown as Json,
    body: draft.body as unknown as Json,
    provenance: draft.provenance,
  })

const isObject = (value: unknown): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isContent = (value: unknown): value is Content =>
  Array.isArray(value) &&
  value.every((part) => {
    if (!isObject(part as Json)) return false
    const held = part as { [key: string]: Json }
    if (held["kind"] === "text") return typeof held["text"] === "string"
    if (held["kind"] === "json") return "value" in held
    if (held["kind"] === "block") return isCanonicalAddress(held["block"])
    return false
  })

const STOPS: readonly string[] = ["halt", "trap", "watchdog", "policy"]

/** Known kinds decode totally — a junk record can never crash a fold;
 * unknown kinds pass through inert (§3 forward compatibility). */
const wellFormed = (body: { [key: string]: Json }): boolean => {
  switch (body["kind"]) {
    case "input":
      return isContent(body["content"])
    case "output": {
      const completion = body["completion"]
      if (!isObject(completion)) return false
      if (typeof completion["stop"] !== "string" || !STOPS.includes(completion["stop"])) return false
      if (!isContent(completion["content"])) return false
      const call = completion["call"]
      return call === undefined || (isObject(call) && typeof call["tool"] === "string")
    }
    case "result":
      return isCanonicalAddress(body["call"]) && isContent(body["content"])
    case "boot": {
      const bindings = body["bindings"] ?? {}
      const config = body["config"] ?? {}
      if (!isObject(bindings) || !isObject(config)) return false
      if (!Object.values(bindings).every((held) => isCanonicalAddress(held))) return false
      for (const field of CONFIG_PINS) {
        const pin = config[field]
        if (pin !== undefined && !isCanonicalAddress(pin)) return false
      }
      const tools = config["tools"]
      return tools === undefined || (Array.isArray(tools) && tools.every((held) => typeof held === "string"))
    }
    case "bytes":
      return isCanonicalAddress(body["blob"]) && typeof body["mediaType"] === "string" && typeof body["size"] === "number"
    default:
      return true // unknown kinds are inert
  }
}

const PROVENANCES: readonly string[] = ["model", "machine", "world", "process"]

export const decodeBlock = (id: Hash, bytes: Uint8Array): Block | undefined => {
  let value: Json
  try {
    value = JSON.parse(textOfBytes(bytes)) as Json
  } catch {
    return undefined // not a record — byte-plane material stays inert to the fold
  }
  if (!isObject(value)) return undefined
  const head = value["head"]
  const parents = value["parents"]
  const body = value["body"]
  const provenance = value["provenance"]
  if (typeof head !== "string" || !Array.isArray(parents) || !isObject(body)) return undefined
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
    head: head as HeadId,
    parents: pins,
    body: body as unknown as Body,
    provenance: provenance as Provenance,
  }
}

/**
 * The exposure law (§3): every typed address a body names is a direct
 * parent, so the graph carries data flow and a closure is a subgraph.
 */
export const exposedHashes = (body: Body): readonly Hash[] => {
  const out: Hash[] = []
  const push = (text: string | undefined): void => {
    if (isCanonicalAddress(text) && !out.includes(text)) out.push(text)
  }
  const pushContent = (content: Content): void => {
    for (const part of content) if (part.kind === "block") push(part.block as string)
  }
  switch (body.kind) {
    case "input":
      pushContent(body.content)
      break
    case "output":
      pushContent(body.completion.content)
      break
    case "result":
      push(body.call as string)
      pushContent(body.content)
      break
    case "boot":
      for (const bound of Object.values(body.bindings)) push(bound)
      for (const pin of CONFIG_PINS) push(body.config[pin] as string | undefined)
      break
    case "bytes":
      push(body.blob as string)
      break
  }
  return out
}

/** The manifest reader — the tree convention's one spelling, load-bearing
 * for path resolution: a json part carrying { tree: { name: address } },
 * or nothing. The addresses inside are canonical or the record would not
 * have decoded. */
export const manifestOf = (body: Body): Readonly<{ [name: string]: string }> | undefined => {
  if (body.kind !== "input") return undefined
  for (const part of body.content) {
    if (part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value)) {
      const tree = (part.value as { readonly [key: string]: unknown })["tree"]
      if (typeof tree === "object" && tree !== null && !Array.isArray(tree)) return tree as { [name: string]: string }
    }
  }
  return undefined
}

/** The one content reader: what a body offers as content. Every consumer —
 * the compiler, the load instruction — reads through here; a second
 * extraction would drift. */
export const contentOfBody = (body: Body): Content => {
  switch (body.kind) {
    case "input":
      return body.content
    case "output":
      return body.completion.content
    case "result":
      return body.content
    default:
      return []
  }
}

/**
 * THE ONE PARENT RULE (§3): parents are the leading trace/base edges plus
 * everything the body exposes — no draft composes its parents by hand, so
 * the closure law cannot be violated at any seam.
 */
export const draftOf = (head: HeadId, body: Body, provenance: Provenance, ...leads: readonly Hash[]): Draft => {
  const parents: Hash[] = []
  for (const held of [...leads, ...exposedHashes(body)]) {
    if (!parents.includes(held)) parents.push(held)
  }
  return { head, parents, body, provenance }
}

/** The §3 pair of a call, spelled once: a result draft whose first parent
 * IS the call (the exposure law lays it), whoever pairs — the step, a
 * close, or the debt program. */
export const pairOf = (head: HeadId, call: Hash, content: Content, provenance: Provenance = "machine"): Draft =>
  draftOf(head, { kind: "result", call, content }, provenance)

/** An address is a function of content alone (§2.1): a draft's identity
 * mints before it lands — closures and atomic pairs spell themselves
 * ahead of the tape. */
export const idOf = (draft: Draft): Hash => mintHash(encodeDraft(draft))
