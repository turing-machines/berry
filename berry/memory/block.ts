import { Address } from "./address.ts"
import type { Json } from "./codec.ts"
import { CanonicalCodec, sameBytes } from "./codec.ts"

export type Provenance = "model" | "processor" | "monitor" | "world" | "process"

/** THE PART GRAMMAR. `text` and `json` are words the content carries
 * itself; `block` is a typed edge to a value the record already holds;
 * `quote` is a typed edge whose projections render the value's text in
 * place (Nelson's transclusion, 1965) — `offset` and `end` slice that text
 * in characters, absent means whole. The record carries addresses; the
 * projections carry content: an observation longer than the inline bound
 * rests once as an addressed value and every result that reports it
 * quotes it, so the text the model reads and the address it can name are
 * one fact, never a copy and a stub. */
export type Part =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Address }>
  | Readonly<{ kind: "quote"; block: Address; offset?: number; end?: number }>

export type Content = readonly Part[]

/** THE VALUE RESULT — the one spelling of a result whose value the record
 * already holds: the receipt, then one typed block edge per value. Every
 * road that answers with a recorded block speaks it — store's roots,
 * set_base's target, a frame's return, a call slot's landing — so a
 * value always travels by name, never re-typed. */
export const valueContent = (...blocks: readonly Address[]): Content =>
  [{ kind: "json", value: { ok: true } }, ...blocks.map((block): Part => ({ kind: "block", block }))]

/** THE OK BIT answers one question: did the act happen? A Tool that ran
 * and observed answers `ok: true` and reports what it saw — an exit code,
 * a signal, an HTTP status, a wall that passed, a process that ended — as
 * data the reader weighs; status is never refusal. `ok: false` is the
 * refusal bit alone: the act did not happen (no such tool, refused
 * arguments, a thrown fault, an interrupt), and `error.code` names why.
 * THE FAULT RESULT is its one envelope — the receipt says no and names
 * the law and the mending act. */
export const faultContent = (code: string, message: string): Content =>
  [{ kind: "json", value: { ok: false, error: { code, message } } }]

/** A content's JSON notation: block parts by address value, the rest as
 * they stand — the one spelling every serializer and projection reads. */
export const contentJson = (content: Content): Json =>
  content.map((part) => part.kind === "block"
    ? { kind: "block", block: part.block.value }
    : part.kind === "quote"
      ? { kind: "quote", block: part.block.value, ...(part.offset === undefined ? {} : { offset: part.offset }), ...(part.end === undefined ? {} : { end: part.end }) }
      : part as unknown as Json)

/** The typed value edges carried by Content, in extensional order — a
 * block part's value and a quote's source alike. */
export const blocksOf = (content: Content): readonly Address[] =>
  content.flatMap((part) => part.kind === "block" || part.kind === "quote" ? [part.block] : [])

/** A quote's slice is a character span: each bound a non-negative safe
 * integer, the end never before the offset, absent bounds meaning whole. */
export const quotePart = (block: Address, offset: unknown, end: unknown): Extract<Part, { kind: "quote" }> => {
  const bound = (name: string, value: unknown): number | undefined => {
    if (value === undefined) return undefined
    if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`quote ${name} must be a non-negative integer`)
    return value as number
  }
  const from = bound("offset", offset)
  const to = bound("end", end)
  if (from !== undefined && to !== undefined && to < from) throw new Error("quote end is before its offset")
  return { kind: "quote", block, ...(from === undefined ? {} : { offset: from }), ...(to === undefined ? {} : { end: to }) }
}

/** The shared arrangement discriminant: one named key in the first JSON
 * part declares how the remaining Content is interpreted. */
export const arrangementOf = (content: readonly unknown[], name: string): Readonly<{ manifest: Readonly<Record<string, Json>>; parts: readonly unknown[] }> | undefined => {
  let manifest: Readonly<Record<string, Json>> | undefined
  const at = content.findIndex((part) => {
    if (!CanonicalCodec.isRecord(part) || part["kind"] !== "json" || !CanonicalCodec.isRecord(part["value"]) || !Object.hasOwn(part["value"], name)) return false
    manifest = part["value"]
    return true
  })
  if (at < 0) return undefined
  if (at !== 0) throw new Error(`${name} manifest must be the first content part`)
  return { manifest: manifest as Readonly<Record<string, Json>>, parts: content.slice(1) }
}

/** The trace partition of the record: the machine's own thinking — what a
 * peer never carries and a lineage projection alone shows. */
export const isTrace = (body: Body): boolean => body.kind === "input" || body.kind === "output" || body.kind === "result"

export type Call = Readonly<{ tool: string; args: Json }>
export type Completion = Readonly<{
  stop: "halt" | "trap" | "watchdog" | "policy"
  content: Content
  call?: Call
  calls?: readonly Call[]
  /** The provider's verbatim reasoning record for this pass. Carried so the
   * wire can hand the model its own thinking back on the next request; it is
   * never rendered as words. */
  reasoning?: Json
}>

export type Chunk = Readonly<{ leaf: Address; size: number }>

export type Body =
  | Readonly<{ kind: "input"; content: Content }>
  | Readonly<{ kind: "data"; content: Content }>
  | Readonly<{ kind: "output"; completion: Completion }>
  | Readonly<{ kind: "result"; content: Content; call?: Address; at?: number }>
  | Readonly<{ kind: "bytes"; mediaType: string; size: number; chunks: readonly Chunk[] }>

/** The one local grammar of a frame return. Absence of `call` is not a
 * generic unpaired state: it means exactly one successful carried child head. */
export const childHeadOf = (body: Body): Address | undefined => {
  if (body.kind !== "result" || body.call !== undefined || body.at !== undefined || body.content.length !== 2) return undefined
  const status = body.content[0]
  const head = body.content[1]
  if (status?.kind !== "json" || !CanonicalCodec.isRecord(status.value) || Object.keys(status.value).length !== 1 || status.value["ok"] !== true) return undefined
  return head?.kind === "block" ? head.block : undefined
}

/** One immutable copy operation for every Block value. Addresses are already
 * frozen values; every container is copied so callers retain no write path. */
const frozen = <T>(value: T): T => {
  if (value instanceof Address || value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return Object.freeze(value.map(frozen)) as T
  return Object.freeze(Object.fromEntries(Object.entries(value)
    .map(([key, held]) => [key, frozen(held)]))) as T
}

export class BlockDraft {
  readonly parents: readonly Address[]
  readonly body: Body
  readonly provenance: Provenance

  constructor(body: Body, provenance: Provenance, leads: readonly Address[] = []) {
    this.body = frozen(body)
    this.provenance = provenance
    this.parents = Address.unique([...leads, ...BlockDraft.#references(this.body)])
    Object.freeze(this)
  }

  static input(content: Content, lead: Address, provenance: Provenance = "world"): BlockDraft {
    return new BlockDraft({ kind: "input", content }, provenance, [lead])
  }

  static data(content: Content, provenance: Provenance = "processor", references: readonly Address[] = []): BlockDraft {
    return new BlockDraft({ kind: "data", content }, provenance, references)
  }

  static output(completion: Completion, lead: Address, provenance: Provenance = "model", references: readonly Address[] = []): BlockDraft {
    return new BlockDraft({ kind: "output", completion }, provenance, [lead, ...references])
  }

  static result(call: Address | undefined, content: Content, landing?: Readonly<{ lead: Address; at?: number }>, references: readonly Address[] = []): BlockDraft {
    if (call === undefined && (landing === undefined || landing.at !== undefined)) throw new Error("a return requires one lead and has no slot")
    const body: Body = { kind: "result", content, ...(call === undefined ? {} : { call }), ...(landing?.at === undefined || landing.at === 0 ? {} : { at: landing.at }) }
    if (call === undefined && childHeadOf(body) === undefined) throw new Error("a return carries exactly one child head")
    return new BlockDraft(
      body,
      "processor",
      landing === undefined ? references : [landing.lead, ...references],
    )
  }

  static bytes(mediaType: string, size: number, chunks: readonly Chunk[], provenance: Provenance): BlockDraft {
    return new BlockDraft({ kind: "bytes", mediaType, size, chunks }, provenance)
  }

  /** Semantic references in body order; the constructor dedups the run. */
  static #references(body: Body): readonly Address[] {
    switch (body.kind) {
      case "input": return blocksOf(body.content)
      case "data": return blocksOf(body.content)
      case "output": return blocksOf(body.completion.content)
      case "result": return [...(body.call === undefined ? [] : [body.call]), ...blocksOf(body.content)]
      case "bytes": return body.chunks.map((chunk) => chunk.leaf)
    }
  }
}

export class Block {
  readonly address: Address
  readonly parents: readonly Address[]
  readonly body: Body
  readonly provenance: Provenance
  readonly size: number

  constructor(address: Address, draft: BlockDraft, size: number) {
    this.address = address
    this.parents = draft.parents
    this.body = draft.body
    this.provenance = draft.provenance
    this.size = size
    Object.freeze(this)
  }

  get content(): Content {
    switch (this.body.kind) {
      case "input":
      case "data":
      case "result":
        return this.body.content
      case "output":
        return this.body.completion.content
      case "bytes":
        return []
    }
  }
}

const PROVENANCE = new Set<string>(["model", "processor", "monitor", "world", "process"])
const STOP = new Set<string>(["halt", "trap", "watchdog", "policy"])

/** The block envelope and identity recipe, in exactly one object. */
export class BlockCodec {
  readonly #json = new CanonicalCodec()

  encode(draft: BlockDraft): Uint8Array {
    return this.#json.encode({
      parents: draft.parents.map((parent) => parent.value),
      body: this.#bodyToJson(draft.body),
      provenance: draft.provenance,
    })
  }

  decode(address: Address, bytes: Uint8Array): Block {
    const value = this.#json.decode(bytes)
    if (!CanonicalCodec.isRecord(value)) throw new Error("block envelope is not an object")
    const parents = value["parents"]
    const provenance = value["provenance"]
    const body = value["body"]
    if (!Array.isArray(parents) || !parents.every((held) => typeof held === "string")) throw new Error("block parents are invalid")
    if (typeof provenance !== "string" || !PROVENANCE.has(provenance)) throw new Error("block provenance is invalid")
    if (!CanonicalCodec.isRecord(body)) throw new Error("block body is invalid")
    const draft = new BlockDraft(this.#bodyFromJson(body), provenance as Provenance, parents.map((parent) => Address.parse(parent as string)))
    const canonical = this.encode(draft)
    if (!Address.derive("block", canonical).equals(address) || !sameBytes(canonical, bytes)) throw new Error("block bytes violate their address or canonical form")
    return new Block(address, draft, bytes.length)
  }

  #bodyToJson(body: Body): Json {
    switch (body.kind) {
      case "input": return { kind: "input", content: contentJson(body.content) }
      case "data": return { kind: "data", content: contentJson(body.content) }
      case "output": return {
        kind: "output",
        completion: {
          stop: body.completion.stop,
          content: contentJson(body.completion.content),
          ...(body.completion.call === undefined ? {} : { call: body.completion.call as unknown as Json }),
          ...(body.completion.calls === undefined ? {} : { calls: body.completion.calls as unknown as Json }),
          ...(body.completion.reasoning === undefined ? {} : { reasoning: body.completion.reasoning }),
        },
      }
      case "result": return { kind: "result", content: contentJson(body.content), ...(body.call === undefined ? {} : { call: body.call.value }), ...(body.at === undefined ? {} : { at: body.at }) }
      case "bytes": return { kind: "bytes", mediaType: body.mediaType, size: body.size, chunks: body.chunks.map((chunk) => ({ leaf: chunk.leaf.value, size: chunk.size })) }
    }
  }

  #bodyFromJson(body: { readonly [key: string]: Json }): Body {
    const kind = body["kind"]
    if (typeof kind !== "string") throw new Error("block kind is invalid")
    const content = (value: Json | undefined): Content => {
      if (!Array.isArray(value)) throw new Error("block content is invalid")
      return value.map((held): Part => {
        if (!CanonicalCodec.isRecord(held) || typeof held["kind"] !== "string") throw new Error("block part is invalid")
        if (held["kind"] === "text" && typeof held["text"] === "string") return { kind: "text", text: held["text"] }
        if (held["kind"] === "json" && held["value"] !== undefined) return { kind: "json", value: held["value"] }
        if (held["kind"] === "block" && typeof held["block"] === "string") return { kind: "block", block: Address.parse(held["block"]) }
        if (held["kind"] === "quote" && typeof held["block"] === "string") return quotePart(Address.parse(held["block"]), held["offset"], held["end"])
        throw new Error("block part is invalid")
      })
    }
    if (kind === "input") return { kind, content: content(body["content"]) }
    if (kind === "data") return { kind, content: content(body["content"]) }
    if (kind === "result" && (body["call"] === undefined || typeof body["call"] === "string")) {
      const at = body["at"]
      if (at !== undefined && (!Number.isSafeInteger(at) || (at as number) < 0)) throw new Error("result slot is invalid")
      if (body["call"] === undefined && at !== undefined) throw new Error("an unpaired result has no slot")
      const result: Body = { kind, content: content(body["content"]), ...(typeof body["call"] === "string" ? { call: Address.parse(body["call"]) } : {}), ...(at === undefined ? {} : { at: at as number }) }
      if (body["call"] === undefined && childHeadOf(result) === undefined) throw new Error("a return carries exactly one child head")
      return result
    }
    if (kind === "output") {
      const completion = body["completion"]
      if (!CanonicalCodec.isRecord(completion) || typeof completion["stop"] !== "string" || !STOP.has(completion["stop"])) throw new Error("completion is invalid")
      const call = completion["call"]
      const calls = completion["calls"]
      const readCall = (held: Json): Call => {
        if (!CanonicalCodec.isRecord(held) || typeof held["tool"] !== "string" || held["args"] === undefined) throw new Error("call is invalid")
        return { tool: held["tool"], args: held["args"] }
      }
      if (call !== undefined && calls !== undefined) throw new Error("completion has two call notations")
      const parsedCalls = calls === undefined ? undefined : Array.isArray(calls) ? calls.map(readCall) : (() => { throw new Error("calls are invalid") })()
      return {
        kind,
        completion: {
          stop: completion["stop"] as Completion["stop"],
          content: content(completion["content"]),
          ...(call === undefined ? {} : { call: readCall(call) }),
          ...(parsedCalls === undefined ? {} : { calls: parsedCalls }),
          ...(completion["reasoning"] === undefined ? {} : { reasoning: completion["reasoning"] }),
        },
      }
    }
    if (kind === "bytes" && typeof body["mediaType"] === "string" && Number.isSafeInteger(body["size"]) && (body["size"] as number) >= 0 && Array.isArray(body["chunks"])) {
      const chunks = body["chunks"].map((held): Chunk => {
        if (!CanonicalCodec.isRecord(held) || typeof held["leaf"] !== "string" || !Number.isSafeInteger(held["size"]) || (held["size"] as number) < 0) throw new Error("chunk is invalid")
        return { leaf: Address.parse(held["leaf"]), size: held["size"] as number }
      })
      if (chunks.reduce((sum, chunk) => sum + chunk.size, 0) !== body["size"]) throw new Error("chunk sizes do not equal payload size")
      return { kind, mediaType: body["mediaType"], size: body["size"] as number, chunks }
    }
    throw new Error(`unknown or malformed block kind: ${kind}`)
  }
}
