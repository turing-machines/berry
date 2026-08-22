import type { Hash, Json } from "../tape/hash.ts"
import { textOfBytes } from "../tape/hash.ts"
import type { Block, Body, Content } from "../tape/block.ts"
import { callsOf, contentOfBody, recordOfContent } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { range } from "../tape/closure.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes, payloadOf } from "../tape/blob-store.ts"
import type { Registers } from "./registers.ts"
import { namesOf } from "./registers.ts"
import type { Handle, Handles } from "./handles.ts"
import { collapse, handleOf, handlesOf } from "./handles.ts"
import type { ToolDefinition } from "./tools.ts"
import { CALL, LOAD, operandOf } from "./tools.ts"
import type { Limits } from "./limits.ts"
import { ProcessorException } from "./exceptions.ts"

/**
 * COMPILE — the window (P§4.5): a deterministic, lossy projection of the
 * closure of the registers' names into at most W characters, with the
 * relocation table beside it. V1 deterministic in (R, σ|cl(R)); V2 ≤ W;
 * V3 reads only cl(R); V4 handles ⊆ cl(R). The policy (D5) is the base
 * cursor plus handles: the messages are the records of base..head in
 * commit order; everything older is reachable only by handle (LOAD) —
 * never the suffix of the stream (T11: a window that is a function of a
 * bounded suffix makes the processor a finite transducer). What the
 * computation must always see — its system text — is the content of the
 * block its tag names (the genesis or spawn block). When the rendering
 * exceeds W the oldest messages collapse to their handle lines first
 * (never the head's); a core that still exceeds W is context_overflow.
 *
 * THE VISIBLE SET is the law of what the window may name (§3.10, Miller
 * Lemma 3): the registers' own names, the records rendered in the window
 * and their parents, the names the system text renders (the tag block's
 * parents), and the names rendered INSIDE a block the window expands (a
 * load's target, a call's value) — the children of a delivered shallow
 * projection. THE WINDOW SHOWS NO RAW ADDRESS: every visible name the
 * window writes — the column, a collapsed line, an address inside a
 * rendered json — is spelled as the table's handle, so what the executor
 * reads is exactly what it may designate (the relocation map is one
 * coding for every rendered token, D6).
 *
 * THE ZIPPER (§4.5, D2): no block enters the window whole beyond the
 * zipper bound — a message shows its first `zipper` characters and a tail
 * naming where `load { handle, from }` continues; a load's answer shows
 * the slice it asked for. So no block is too large to read, by
 * construction: block_too_large is not an outcome of this machine. The
 * readable text of a block is its content's words, or — for a bytes
 * descriptor of a textual media type — its payload read off the leaves
 * (cl(R) reaches them through the descriptor); a binary payload is a
 * stated line: its kind and size, for a program or a reading model.
 */
export type MessageBlock =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "tool_use"; id: string; name: string; input: Json }>
  | Readonly<{ type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }>

export type Message = Readonly<{ role: "user" | "assistant" | "tool"; blocks: readonly MessageBlock[] }>

export type Context = Readonly<{ system: string; tools: readonly ToolDefinition[]; messages: readonly Message[]; handles: Handles; size: number }>

/** What the window reads from: the decoded blocks and the leaves their descriptors name. */
export type Store = Readonly<{ read: BlockReader; leaves: Pick<BlobStore, "read"> }>

/** A declared media type whose payload is words when it decodes. */
export const isTextual = (mediaType: string): boolean => /^text\/|json|xml|javascript/.test(mediaType.split(";")[0] ?? "")

/** The table's spelling of a name — the one notation the window writes;
 * `has` tells a visible name from a string that merely looks like one. */
type Spell = ((hash: Hash) => Handle) & Readonly<{ has: (hash: Hash) => boolean }>

/** A content's words: text as written, a json as its canonical text, a
 * named block as its handle line (load expands it). Text parts run into
 * each other exactly as written; parts of different kinds stand one space
 * apart unless a side already breathes — a json part once glued to the
 * word after it read as one token. */
const textOf = (content: Content, read: BlockReader, spell: Spell): string => {
  let out = ""
  content.forEach((part, at) => {
    let spoken: string
    if (part.kind === "text") spoken = part.text
    // a visible name inside a json value is written as its handle — the one coding of every rendered token
    else if (part.kind === "json") spoken = JSON.stringify(part.value, (_key, value: unknown) => (typeof value === "string" && spell.has(value as Hash) ? spell(value as Hash) : value))
    else {
      const block = read(part.block)
      spoken = block === undefined ? `[${spell(part.block)}]` : collapse(block, spell(part.block))
    }
    const before = content[at - 1]
    if (before !== undefined && !(before.kind === "text" && part.kind === "text") && out !== "" && spoken !== "" && !/\s$/.test(out) && !/^\s/.test(spoken)) out += " "
    out += spoken
  })
  return out
}

/** The readable text of one block: its words, or its payload's words. */
const readableOf = (block: Block, store: Store, spell: Spell): string => {
  const body: Body = block.body
  if (body.kind !== "bytes") return textOf(contentOfBody(body), store.read, spell)
  if (!isTextual(body.mediaType)) return `${collapse(block, spell(block.id))} — a binary payload: a program or a reading model takes it`
  return textOfBytes(concatBytes([...payloadOf(store.leaves, body)]))
}

/** The zipper: the focus `from`..`from + zipper` of a text and, when more
 * remains, the tail that names the next focus — `load { handle, from }`. */
const zipperOf = (text: string, handle: string, from: number, limits: Limits): string => {
  if (from > 0 && from >= text.length) return `…(the record has ${text.length} characters; from ${from} is past its end)`
  const at = Math.max(0, Math.min(from, text.length))
  const end = Math.min(text.length, at + limits.zipper)
  const focus = text.slice(at, end)
  const rest = text.length - end
  return `${at === 0 ? "" : `…(from ${at}) `}${focus}${rest === 0 ? "" : ` …[+${rest} chars: load { handle: "${handle}", from: ${end} }]`}`
}

/** Every rendered record shows its own handle first: the window's Env is
 * the list of visible names, and the executor must be able to designate
 * any rendered record (set_base, load) — so the handle is written, never
 * guessed. The record's own words ride the zipper from 0. */
const headed = (block: Block, text: string, limits: Limits, spell: Spell): string => `[${spell(block.id)}] ${zipperOf(text, spell(block.id), 0, limits)}`

/** The block a result EXPANDS in the window — the delivered projection
 * whose own names become visible: a load's target (the record the call
 * asked for), a closed call's value (the child's terminal record). */
const expandedOf = (block: Block, read: BlockReader): Readonly<{ tool: string; named: Block }> | undefined => {
  const body = block.body
  if (body.kind !== "result") return undefined
  const call = read(body.call)
  const use = call?.body.kind === "output" ? callsOf(call.body.completion)[body.at ?? 0] : undefined
  if (use === undefined || (use.tool !== LOAD && use.tool !== CALL)) return undefined
  if (recordOfContent(body.content)?.["error"] !== undefined) return undefined
  const target = body.content.find((part) => part.kind === "block")
  const named = target?.kind === "block" ? read(target.block) : undefined
  return named === undefined ? undefined : { tool: use.tool, named }
}

const messageOf = (block: Block, store: Store, limits: Limits, spell: Spell): Message | undefined => {
  const { read } = store
  const body = block.body
  if (body.kind === "input") return { role: "user", blocks: [{ type: "text", text: headed(block, textOf(body.content, read, spell), limits, spell) }] }
  if (body.kind === "output") {
    // the record's block parts are the names its words and calls designated — provenance edges (record.ts), already
    // written where they were designated; rendering them again would teach the executor to copy collapsed lines
    const text = textOf(body.completion.content.filter((part) => part.kind !== "block"), read, spell)
    const uses = callsOf(body.completion).map((call, at): MessageBlock => ({ type: "tool_use", id: `${spell(block.id)}:${at}`, name: call.tool, input: call.args }))
    return { role: "assistant", blocks: [{ type: "text", text: headed(block, text, limits, spell) }, ...uses] }
  }
  if (body.kind === "result") {
    const record = recordOfContent(body.content)
    const error = record?.["error"]
    const expanded = expandedOf(block, read)
    let content: string
    if (expanded?.tool === LOAD) {
      // a load's answer: the named block's readable text, the slice the call asked for; a binary payload's statement stands whole.
      // THE PROJECTION SHOWS THE CHILDREN'S NAMES (Miller): the record's parents its words do not already name — the previous
      // record, its tag, its base, its frame — follow as `parents:` so the chain behind a loaded record is one load away
      const { named } = expanded
      const from = typeof record?.["from"] === "number" ? record["from"] : 0
      const stated = named.body.kind === "bytes" && !isTextual(named.body.mediaType)
      const inWords = new Set(contentOfBody(named.body).flatMap((part) => (part.kind === "block" ? [part.block] : [])))
      const links = named.parents.filter((parent) => !inWords.has(parent) && read(parent) !== undefined)
      content = `[${spell(block.id)}] ${stated ? readableOf(named, store, spell) : zipperOf(readableOf(named, store, spell), spell(named.id), from, limits)}${links.length === 0 ? "" : `\nparents: ${links.map(spell).join(" ")}`}`
    } else if (expanded?.tool === CALL) {
      // a closed call's result: the child's terminal record expands one level — the value, not a pointer to it
      content = headed(block, textOf(contentOfBody(expanded.named.body), read, spell), limits, spell)
    } else {
      content = headed(block, textOf(body.content, read, spell), limits, spell)
    }
    return { role: "tool", blocks: [{ type: "tool_result", tool_use_id: `${spell(body.call)}:${body.at ?? 0}`, content, ...(error === undefined ? {} : { is_error: true }) }] }
  }
  return undefined // data, bytes, unknown kinds: reachable by handle, never a message
}

/** The system text of a computation: under a frame, the `system` the call
 * asked for (CallPolicy: the program rides the call record); at the top,
 * the content of the block the tag names — the genesis block's text, with
 * the names it holds written as handles. */
const systemOf = (registers: Registers, read: BlockReader, spell: Spell): string => {
  if (registers.frame !== undefined) {
    const frame = read(registers.frame)
    if (frame?.body.kind === "output") {
      const call = callsOf(frame.body.completion)[0]
      const asked = call === undefined ? undefined : operandOf(call.args, "system")
      if (asked !== undefined) return asked
    }
  }
  const tagBlock = read(registers.tag)
  return tagBlock === undefined ? "" : textOf(contentOfBody(tagBlock.body), read, spell)
}

const sizeOf = (system: string, tools: readonly ToolDefinition[], messages: readonly Message[]): number =>
  system.length + JSON.stringify(tools).length + JSON.stringify(messages).length

export const compile = (store: Store, registers: Registers, tools: readonly ToolDefinition[], limits: Limits): Context => {
  const { read } = store
  const records = range(read, [registers.base], [registers.head])
  // THE VISIBLE SET: names(R); the names the system text renders — the parents of the block whose content it is: the tag block at
  // the top, and under a frame the call record, whose `system` operand is the child's text (the handles the caller wrote into it
  // ride the call record as edges, so the caller hands the child records by writing their handles); every rendered record and
  // its parents; the names inside every block the window expands
  const visible = new Set<Hash>(namesOf(registers))
  for (const parent of read(registers.tag)?.parents ?? []) visible.add(parent)
  for (const parent of (registers.frame === undefined ? undefined : read(registers.frame))?.parents ?? []) visible.add(parent)
  for (const block of records) {
    visible.add(block.id)
    for (const parent of block.parents) visible.add(parent)
    for (const parent of expandedOf(block, read)?.named.parents ?? []) visible.add(parent)
  }
  const handles = handlesOf(visible)
  const spelled = new Map<Hash, Handle>()
  for (const [handle, hash] of handles) spelled.set(hash, handle)
  const spell: Spell = Object.assign((hash: Hash) => spelled.get(hash) ?? handleOf(hash), { has: (hash: Hash) => spelled.has(hash) })
  const system = systemOf(registers, read, spell)
  const messages: Message[] = []
  const sources: Hash[] = []
  for (const block of records) {
    const message = messageOf(block, store, limits, spell)
    if (message !== undefined) {
      messages.push(message)
      sources.push(block.id)
    }
  }
  // truncation (D5): collapse the oldest messages to their handle lines until the window fits; the head's message never collapses
  for (let at = 0; sizeOf(system, tools, messages) > limits.contextWindow && at < messages.length - 1; at += 1) {
    const id = sources[at] as Hash
    messages[at] = { role: messages[at]!.role, blocks: [{ type: "text", text: collapse(read(id) as Block, spell(id)) }] }
  }
  const size = sizeOf(system, tools, messages)
  if (size > limits.contextWindow) throw new ProcessorException("context_overflow", `the irreducible window (system, tools, the head's record) is ${size} characters against a window of ${limits.contextWindow}`)
  return { system, tools, messages, handles, size }
}
