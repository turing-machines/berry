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
 * road that answers with a recorded block speaks it — store's root,
 * a frame's return, a call slot's landing — so a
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
export const partJson = (part: Part): Json =>
  part.kind === "block"
    ? { kind: "block", block: part.block.value }
    : part.kind === "quote"
      ? { kind: "quote", block: part.block.value, ...(part.offset === undefined ? {} : { offset: part.offset }), ...(part.end === undefined ? {} : { end: part.end }) }
      : part as unknown as Json
export const contentJson = (content: Content): Json => content.map(partJson)

/** The typed value edges carried by Content, in extensional order — a
 * block part's value and a quote's source alike. */
export const blocksOf = (content: Content): readonly Address[] =>
  content.flatMap((part) => part.kind === "block" || part.kind === "quote" ? [part.block] : [])

/** An output is one ordered stream. Calls are instructions; every other item
 * is ordinary content. The projections are derived, never stored twice. */
export type Call = Readonly<{ kind: "call"; tool: string; args: Json }>
export type OutputItem = Part | Call
export const contentOf = (items: readonly OutputItem[]): Content =>
  items.filter((item): item is Part => item.kind !== "call")
export const callsOf = (items: readonly OutputItem[]): readonly Call[] =>
  items.filter((item): item is Call => item.kind === "call")

/** THE USAGE VECTOR — the provider's own count of one cycle, recorded
 * verbatim as the cycle's fact: input, output and total tokens, the cached
 * and cache-written parts of the input, the reasoning part of the output,
 * and the service tier the pass ran under. Every accounting is a fold over
 * these; nothing derived (a price, a sum) is ever stored beside them. */
export type Usage = Readonly<{
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  serviceTier?: string
}>

type OutputMatter = Readonly<{
  items: readonly OutputItem[]
  continuation?: Json
  usage?: Usage
}>
export type Output = OutputMatter & (
  | Readonly<{ status: "completed" | "refused" | "watchdog" }>
  | Readonly<{ status: "incomplete"; reason?: "max_output" | "other" }>
)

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

type Chunk = Readonly<{ leaf: Address; size: number }>

export type Body =
  | Readonly<{ kind: "input"; content: Content }>
  | Readonly<{ kind: "data"; content: Content }>
  | (Readonly<{ kind: "output" }> & Output)
  | Readonly<{ kind: "result"; content: Content; call?: Address; at?: number }>
  | Readonly<{ kind: "bytes"; mediaType: string; size: number; chunks: readonly Chunk[] }>

/** The one local grammar of a frame return. Absence of `call` is not a
 * generic unpaired state: its sole content part is the carried child head. */
export const childHeadOf = (body: Body): Address | undefined => {
  if (body.kind !== "result" || body.call !== undefined || body.at !== undefined || body.content.length !== 1) return undefined
  const head = body.content[0]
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

  static output(output: Output, lead: Address, provenance: Provenance = "model", references: readonly Address[] = []): BlockDraft {
    return new BlockDraft({ kind: "output", ...output }, provenance, [lead, ...references])
  }

  static result(call: Address | undefined, content: Content, landing?: Readonly<{ lead: Address; at?: number }>): BlockDraft {
    if (call === undefined && (landing === undefined || landing.at !== undefined)) throw new Error("a return requires one lead and has no slot")
    const body: Body = { kind: "result", content, ...(call === undefined ? {} : { call }), ...(landing?.at === undefined || landing.at === 0 ? {} : { at: landing.at }) }
    if (call === undefined && childHeadOf(body) === undefined) throw new Error("a return carries exactly one child head")
    return new BlockDraft(
      body,
      "processor",
      landing === undefined ? [] : [landing.lead],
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
      case "output": return blocksOf(contentOf(body.items))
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
        return contentOf(this.body.items)
      case "bytes":
        return []
    }
  }
}

const PROVENANCE = new Set<string>(["model", "processor", "monitor", "world", "process"])
const OUTPUT_STATUS = new Set<string>(["completed", "incomplete", "refused", "watchdog"])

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
        status: body.status,
        items: body.items.map((item): Json => item.kind === "call"
          ? { kind: "call", tool: item.tool, args: item.args }
          : partJson(item)),
        ...(body.status === "incomplete" && body.reason !== undefined ? { reason: body.reason } : {}),
        ...(body.continuation === undefined ? {} : { continuation: body.continuation }),
        ...(body.usage === undefined ? {} : { usage: body.usage as unknown as Json }),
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
    if (kind === "output" && typeof body["status"] === "string" && OUTPUT_STATUS.has(body["status"]) && Array.isArray(body["items"])) {
      const items = body["items"].map((held): OutputItem => {
        if (CanonicalCodec.isRecord(held) && held["kind"] === "call" && typeof held["tool"] === "string" && held["args"] !== undefined) {
          return { kind: "call", tool: held["tool"], args: held["args"] }
        }
        return content([held])[0] as Part
      })
      const usage = body["usage"]
      const count = (record: Readonly<Record<string, Json>>, name: string, optional = false): number | undefined => {
        const value = record[name]
        if (value === undefined && optional) return undefined
        if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`usage ${name} is invalid`)
        return value as number
      }
      const measured: Usage | undefined = usage === undefined ? undefined : (() => {
        if (!CanonicalCodec.isRecord(usage)) throw new Error("usage is invalid")
        const cachedInputTokens = count(usage, "cachedInputTokens", true)
        const cacheWriteTokens = count(usage, "cacheWriteTokens", true)
        const reasoningTokens = count(usage, "reasoningTokens", true)
        const serviceTier = usage["serviceTier"]
        if (serviceTier !== undefined && (typeof serviceTier !== "string" || serviceTier === "")) throw new Error("usage serviceTier is invalid")
        return {
          inputTokens: count(usage, "inputTokens") as number,
          outputTokens: count(usage, "outputTokens") as number,
          totalTokens: count(usage, "totalTokens") as number,
          ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
          ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
          ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
          ...(serviceTier === undefined ? {} : { serviceTier: serviceTier as string }),
        }
      })()
      const reason = body["reason"]
      if (reason !== undefined && (body["status"] !== "incomplete" || (reason !== "max_output" && reason !== "other"))) throw new Error("output reason is invalid")
      return {
        kind,
        status: body["status"] as Output["status"],
        items,
        ...(reason === undefined ? {} : { reason: reason as "max_output" | "other" }),
        ...(body["continuation"] === undefined ? {} : { continuation: body["continuation"] }),
        ...(measured === undefined ? {} : { usage: measured }),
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

/** THE RECORDED LIFE OF A SESSION: the record's own spellings of a process's
 * launch and death, folded once for every reader — power-on revival and the
 * window's live line read this one predicate, so they can never disagree on
 * who is alive. A launch is an `ok: true` result carrying `process` and
 * `launch`; death is an `exit`, `lost` or `gone` event or terminal spelled in
 * any result or process input, a notice consumed into a receipt included;
 * names never reuse, so death needs no order. */
export type SessionLedger = Readonly<{
  launched: ReadonlyMap<string, Readonly<{ launch: Json; block: Block }>>
  dead: ReadonlySet<string>
  sequences: ReadonlyMap<string, number>
}>

export const sessionLedger = (blocks: readonly Block[]): SessionLedger => {
  const launched = new Map<string, Readonly<{ launch: Json; block: Block }>>()
  const dead = new Set<string>()
  const sequences = new Map<string, number>()
  for (const block of blocks) {
    const result = block.body.kind === "result"
    if (!result && !(block.body.kind === "input" && block.provenance === "process")) continue
    for (const part of block.content) {
      if (part.kind !== "json" || !CanonicalCodec.isRecord(part.value)) continue
      const value = part.value
      const process = value["process"]
      if (typeof process !== "string") continue
      if (result && value["ok"] === true && value["launch"] !== undefined) launched.set(process, { launch: value["launch"], block })
      const spoken = value["event"] ?? value["terminal"]
      if (spoken === "exit" || spoken === "lost" || spoken === "gone") dead.add(process)
      const sequence = value["sequence"]
      if (Number.isSafeInteger(sequence) && (sequence as number) >= 0) sequences.set(process, Math.max(sequences.get(process) ?? 0, (sequence as number) + 1))
    }
  }
  return { launched, dead, sequences }
}

/** The sessions the ledger says are alive, in launch order. */
export const liveSessions = (ledger: SessionLedger): readonly Readonly<{ process: string; launch: Json }>[] =>
  [...ledger.launched].filter(([process]) => !ledger.dead.has(process)).map(([process, entry]) => ({ process, launch: entry.launch }))
