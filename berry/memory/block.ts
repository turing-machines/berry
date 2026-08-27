import { Address } from "./address.ts"
import type { Json } from "./codec.ts"
import { CanonicalCodec } from "./codec.ts"

export type Provenance = "model" | "processor" | "monitor" | "world" | "process"

export type Part =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Address }>

export type Content = readonly Part[]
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
  | Readonly<{ kind: "input"; content: Content; tag: Address }>
  | Readonly<{ kind: "data"; content: Content }>
  | Readonly<{ kind: "output"; completion: Completion; tag: Address; base: Address; frame?: Address }>
  | Readonly<{ kind: "result"; call: Address; content: Content; at?: number; tag: Address }>
  | Readonly<{ kind: "bytes"; mediaType: string; size: number; chunks: readonly Chunk[] }>

const frozenJson = (value: Json): Json => {
  if (Array.isArray(value)) return Object.freeze(value.map(frozenJson))
  if (typeof value === "object" && value !== null) {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, held]) => [key, frozenJson(held)])))
  }
  return value
}

const frozenContent = (content: Content): Content => Object.freeze(content.map((part): Part => {
  if (part.kind === "text") return Object.freeze({ kind: "text", text: part.text })
  if (part.kind === "json") return Object.freeze({ kind: "json", value: frozenJson(part.value) })
  return Object.freeze({ kind: "block", block: part.block })
}))

const frozenCall = (call: Call): Call => Object.freeze({ tool: call.tool, args: frozenJson(call.args) })

const frozenCompletion = (completion: Completion): Completion => Object.freeze({
  stop: completion.stop,
  content: frozenContent(completion.content),
  ...(completion.call === undefined ? {} : { call: frozenCall(completion.call) }),
  ...(completion.calls === undefined ? {} : { calls: Object.freeze(completion.calls.map(frozenCall)) }),
  ...(completion.reasoning === undefined ? {} : { reasoning: frozenJson(completion.reasoning) }),
})

const frozenBody = (body: Body): Body => {
  switch (body.kind) {
    case "input": return Object.freeze({ kind: "input", content: frozenContent(body.content), tag: body.tag })
    case "data": return Object.freeze({ kind: "data", content: frozenContent(body.content) })
    case "output": return Object.freeze({ kind: "output", completion: frozenCompletion(body.completion), tag: body.tag, base: body.base, ...(body.frame === undefined ? {} : { frame: body.frame }) })
    case "result": return Object.freeze({ kind: "result", call: body.call, content: frozenContent(body.content), ...(body.at === undefined ? {} : { at: body.at }), tag: body.tag })
    case "bytes": return Object.freeze({ kind: "bytes", mediaType: body.mediaType, size: body.size, chunks: Object.freeze(body.chunks.map((chunk) => Object.freeze({ leaf: chunk.leaf, size: chunk.size }))) })
  }
}

export class BlockDraft {
  readonly parents: readonly Address[]
  readonly body: Body
  readonly provenance: Provenance

  constructor(body: Body, provenance: Provenance, leads: readonly Address[] = []) {
    this.body = frozenBody(body)
    this.provenance = provenance
    const parents: Address[] = []
    const push = (address: Address): void => {
      if (!parents.some((held) => held.equals(address))) parents.push(address)
    }
    for (const address of leads) push(address)
    for (const address of BlockDraft.references(this.body)) push(address)
    this.parents = parents
    Object.freeze(this.parents)
    Object.freeze(this)
  }

  static input(content: Content, tag: Address, lead: Address, provenance: Provenance = "world"): BlockDraft {
    return new BlockDraft({ kind: "input", content, tag }, provenance, [lead])
  }

  static data(content: Content, provenance: Provenance = "processor", references: readonly Address[] = []): BlockDraft {
    return new BlockDraft({ kind: "data", content }, provenance, references)
  }

  static output(completion: Completion, registers: Readonly<{ head: Address; base: Address; tag: Address; frame?: Address }>, provenance: Provenance = "model", references: readonly Address[] = []): BlockDraft {
    return new BlockDraft(
      { kind: "output", completion, tag: registers.tag, base: registers.base, ...(registers.frame === undefined ? {} : { frame: registers.frame }) },
      provenance,
      [registers.head, ...references],
    )
  }

  static result(call: Address, tag: Address, content: Content, slot?: Readonly<{ at: number; lead: Address }>, references: readonly Address[] = []): BlockDraft {
    return new BlockDraft(
      { kind: "result", call, content, tag, ...(slot === undefined || slot.at === 0 ? {} : { at: slot.at }) },
      "processor",
      slot === undefined ? references : [slot.lead, ...references],
    )
  }

  static bytes(mediaType: string, size: number, chunks: readonly Chunk[], provenance: Provenance): BlockDraft {
    return new BlockDraft({ kind: "bytes", mediaType, size, chunks }, provenance)
  }

  private static references(body: Body): readonly Address[] {
    const out: Address[] = []
    const push = (address: Address): void => {
      if (!out.some((held) => held.equals(address))) out.push(address)
    }
    const content = (held: Content): void => {
      for (const part of held) if (part.kind === "block") push(part.block)
    }
    switch (body.kind) {
      case "input":
        content(body.content)
        push(body.tag)
        break
      case "data":
        content(body.content)
        break
      case "output":
        content(body.completion.content)
        push(body.tag)
        push(body.base)
        if (body.frame !== undefined) push(body.frame)
        break
      case "result":
        push(body.call)
        content(body.content)
        push(body.tag)
        break
      case "bytes":
        for (const chunk of body.chunks) push(chunk.leaf)
        break
    }
    return out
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
    if (!this.#json.isRecord(value)) throw new Error("block envelope is not an object")
    const parents = value["parents"]
    const provenance = value["provenance"]
    const body = value["body"]
    if (!Array.isArray(parents) || !parents.every((held) => typeof held === "string")) throw new Error("block parents are invalid")
    if (typeof provenance !== "string" || !PROVENANCE.has(provenance)) throw new Error("block provenance is invalid")
    if (!this.#json.isRecord(body)) throw new Error("block body is invalid")
    const draft = new BlockDraft(this.#bodyFromJson(body), provenance as Provenance, parents.map((parent) => Address.parse(parent as string)))
    const canonical = this.encode(draft)
    if (!Address.derive("block", canonical).equals(address) || !this.#same(canonical, bytes)) throw new Error("block bytes violate their address or canonical form")
    return new Block(address, draft, bytes.length)
  }

  #bodyToJson(body: Body): Json {
    const content = (held: Content): Json => held.map((part) => part.kind === "block" ? { kind: "block", block: part.block.value } : part as unknown as Json)
    switch (body.kind) {
      case "input": return { kind: "input", content: content(body.content), tag: body.tag.value }
      case "data": return { kind: "data", content: content(body.content) }
      case "output": return {
        kind: "output",
        completion: {
          stop: body.completion.stop,
          content: content(body.completion.content),
          ...(body.completion.call === undefined ? {} : { call: body.completion.call as unknown as Json }),
          ...(body.completion.calls === undefined ? {} : { calls: body.completion.calls as unknown as Json }),
          ...(body.completion.reasoning === undefined ? {} : { reasoning: body.completion.reasoning }),
        },
        tag: body.tag.value,
        base: body.base.value,
        ...(body.frame === undefined ? {} : { frame: body.frame.value }),
      }
      case "result": return { kind: "result", call: body.call.value, content: content(body.content), ...(body.at === undefined ? {} : { at: body.at }), tag: body.tag.value }
      case "bytes": return { kind: "bytes", mediaType: body.mediaType, size: body.size, chunks: body.chunks.map((chunk) => ({ leaf: chunk.leaf.value, size: chunk.size })) }
    }
  }

  #bodyFromJson(body: { readonly [key: string]: Json }): Body {
    const kind = body["kind"]
    if (typeof kind !== "string") throw new Error("block kind is invalid")
    const content = (value: Json | undefined): Content => {
      if (!Array.isArray(value)) throw new Error("block content is invalid")
      return value.map((held): Part => {
        if (!this.#json.isRecord(held) || typeof held["kind"] !== "string") throw new Error("block part is invalid")
        if (held["kind"] === "text" && typeof held["text"] === "string") return { kind: "text", text: held["text"] }
        if (held["kind"] === "json" && held["value"] !== undefined) return { kind: "json", value: held["value"] }
        if (held["kind"] === "block" && typeof held["block"] === "string") return { kind: "block", block: Address.parse(held["block"]) }
        throw new Error("block part is invalid")
      })
    }
    if (kind === "input" && typeof body["tag"] === "string") return { kind, content: content(body["content"]), tag: Address.parse(body["tag"]) }
    if (kind === "data") return { kind, content: content(body["content"]) }
    if (kind === "result" && typeof body["call"] === "string" && typeof body["tag"] === "string") {
      const at = body["at"]
      if (at !== undefined && (!Number.isSafeInteger(at) || (at as number) < 0)) throw new Error("result slot is invalid")
      return { kind, call: Address.parse(body["call"]), content: content(body["content"]), ...(at === undefined ? {} : { at: at as number }), tag: Address.parse(body["tag"]) }
    }
    if (kind === "output" && typeof body["tag"] === "string" && typeof body["base"] === "string") {
      const completion = body["completion"]
      if (!this.#json.isRecord(completion) || typeof completion["stop"] !== "string" || !STOP.has(completion["stop"])) throw new Error("completion is invalid")
      const call = completion["call"]
      const calls = completion["calls"]
      const readCall = (held: Json): Call => {
        if (!this.#json.isRecord(held) || typeof held["tool"] !== "string" || held["args"] === undefined) throw new Error("call is invalid")
        return { tool: held["tool"], args: held["args"] }
      }
      if (call !== undefined && calls !== undefined) throw new Error("completion has two call notations")
      const parsedCalls = calls === undefined ? undefined : Array.isArray(calls) ? calls.map(readCall) : (() => { throw new Error("calls are invalid") })()
      const frame = body["frame"]
      if (frame !== undefined && typeof frame !== "string") throw new Error("frame is invalid")
      return {
        kind,
        completion: {
          stop: completion["stop"] as Completion["stop"],
          content: content(completion["content"]),
          ...(call === undefined ? {} : { call: readCall(call) }),
          ...(parsedCalls === undefined ? {} : { calls: parsedCalls }),
          ...(completion["reasoning"] === undefined ? {} : { reasoning: completion["reasoning"] }),
        },
        tag: Address.parse(body["tag"]),
        base: Address.parse(body["base"]),
        ...(frame === undefined ? {} : { frame: Address.parse(frame) }),
      }
    }
    if (kind === "bytes" && typeof body["mediaType"] === "string" && Number.isSafeInteger(body["size"]) && (body["size"] as number) >= 0 && Array.isArray(body["chunks"])) {
      const chunks = body["chunks"].map((held): Chunk => {
        if (!this.#json.isRecord(held) || typeof held["leaf"] !== "string" || !Number.isSafeInteger(held["size"]) || (held["size"] as number) < 0) throw new Error("chunk is invalid")
        return { leaf: Address.parse(held["leaf"]), size: held["size"] as number }
      })
      if (chunks.reduce((sum, chunk) => sum + chunk.size, 0) !== body["size"]) throw new Error("chunk sizes do not equal payload size")
      return { kind, mediaType: body["mediaType"], size: body["size"] as number, chunks }
    }
    throw new Error(`unknown or malformed block kind: ${kind}`)
  }

  #same(left: Uint8Array, right: Uint8Array): boolean {
    if (left.length !== right.length) return false
    for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false
    return true
  }
}
