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
import type { Handles } from "./handles.ts"
import { collapse, handleOf, handlesOf } from "./handles.ts"
import type { ToolDefinition } from "./tools.ts"
import { operandOf } from "./tools.ts"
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

export type CompilePolicy = Readonly<{ truncation: "collapse-oldest" }>

/** What the window reads from: the decoded blocks and the leaves their descriptors name. */
export type Store = Readonly<{ read: BlockReader; leaves: Pick<BlobStore, "read"> }>

/** A declared media type whose payload is words when it decodes. */
export const isTextual = (mediaType: string): boolean => /^text\/|json|xml|javascript/.test(mediaType.split(";")[0] ?? "")

const textOf = (content: Content, read: BlockReader): string =>
  content
    .map((part) => {
      if (part.kind === "text") return part.text
      if (part.kind === "json") return JSON.stringify(part.value)
      const block = read(part.block)
      return block === undefined ? `[${handleOf(part.block)}]` : collapse(block) // a named block stands as its handle line; load expands it
    })
    .join("")

/** The readable text of one block: its words, or its payload's words. */
const readableOf = (block: Block, store: Store): string => {
  const body: Body = block.body
  if (body.kind !== "bytes") return textOf(contentOfBody(body), store.read)
  if (!isTextual(body.mediaType)) return `${collapse(block)} — a binary payload: a program or a reading model takes it`
  return textOfBytes(concatBytes([...payloadOf(store.leaves as BlobStore, body)]))
}

/** The zipper: the focus `from`..`from + zipper` of a text and, when more
 * remains, the tail that names the next focus — `load { handle, from }`. */
const zipperOf = (text: string, handle: string, from: number, limits: Limits): string => {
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
const headed = (block: Block, text: string, limits: Limits): string => `[${handleOf(block.id)}] ${zipperOf(text, handleOf(block.id), 0, limits)}`

const messageOf = (block: Block, store: Store, limits: Limits): Message | undefined => {
  const { read } = store
  const body = block.body
  if (body.kind === "input") return { role: "user", blocks: [{ type: "text", text: headed(block, textOf(body.content, read), limits) }] }
  if (body.kind === "output") {
    const text = textOf(body.completion.content, read)
    const uses = callsOf(body.completion).map((call, at): MessageBlock => ({ type: "tool_use", id: `${handleOf(block.id)}:${at}`, name: call.tool, input: call.args }))
    return { role: "assistant", blocks: [{ type: "text", text: headed(block, text, limits) }, ...uses] }
  }
  if (body.kind === "result") {
    const call = read(body.call)
    const use = call?.body.kind === "output" ? callsOf(call.body.completion)[body.at ?? 0] : undefined
    const record = recordOfContent(body.content)
    const error = record?.["error"]
    const target = body.content.find((part) => part.kind === "block")
    const named = target?.kind === "block" ? read(target.block) : undefined
    let content: string
    if (use?.tool === "load" && named !== undefined && error === undefined) {
      // a load's answer: the named block's readable text, the slice the call asked for; a binary payload's statement stands whole
      const from = typeof record?.["from"] === "number" ? record["from"] : 0
      const stated = named.body.kind === "bytes" && !isTextual(named.body.mediaType)
      content = `[${handleOf(block.id)}] ${stated ? readableOf(named, store) : zipperOf(readableOf(named, store), handleOf(named.id), from, limits)}`
    } else if (use?.tool === "call" && named !== undefined && error === undefined) {
      // a closed call's result: the child's terminal record expands one level — the value, not a pointer to it
      content = headed(block, textOf(contentOfBody(named.body), read), limits)
    } else {
      content = headed(block, textOf(body.content, read), limits)
    }
    return { role: "tool", blocks: [{ type: "tool_result", tool_use_id: `${handleOf(body.call)}:${body.at ?? 0}`, content, ...(error === undefined ? {} : { is_error: true }) }] }
  }
  return undefined // data, bytes, unknown kinds: reachable by handle, never a message
}

/** The system text of a computation: under a frame, the `system` the call
 * asked for (CallPolicy: the program rides the call record); at the top,
 * the content of the block the tag names — the genesis block's text. */
const systemOf = (registers: Registers, read: BlockReader): string => {
  if (registers.frame !== undefined) {
    const frame = read(registers.frame)
    if (frame?.body.kind === "output") {
      const call = callsOf(frame.body.completion)[0]
      const asked = call === undefined ? undefined : operandOf(call.args, "system")
      if (asked !== undefined) return asked
    }
  }
  const tagBlock = read(registers.tag)
  return tagBlock === undefined ? "" : textOf(contentOfBody(tagBlock.body), read)
}

const sizeOf = (system: string, tools: readonly ToolDefinition[], messages: readonly Message[]): number =>
  system.length + JSON.stringify(tools).length + JSON.stringify(messages).length

export const compile = (store: Store, registers: Registers, tools: readonly ToolDefinition[], policy: CompilePolicy, limits: Limits): Context => {
  const { read } = store
  const system = systemOf(registers, read)
  const records = range(read, [registers.base], [registers.head])
  const visible = new Set<Hash>(namesOf(registers))
  for (const block of records) {
    visible.add(block.id)
    for (const parent of block.parents) visible.add(parent)
  }
  const messages: Message[] = []
  const sources: Hash[] = []
  for (const block of records) {
    const message = messageOf(block, store, limits)
    if (message !== undefined) {
      messages.push(message)
      sources.push(block.id)
    }
  }
  // truncation (D5): collapse the oldest messages to their handle lines until the window fits; the head's message never collapses
  if (policy.truncation === "collapse-oldest") {
    let at = 0
    while (sizeOf(system, tools, messages) > limits.contextWindow && at < messages.length - 1) {
      const id = sources[at] as Hash
      const block = read(id) as Block
      messages[at] = { role: messages[at]!.role, blocks: [{ type: "text", text: collapse(block) }] }
      at += 1
    }
  }
  const size = sizeOf(system, tools, messages)
  if (size > limits.contextWindow) throw new ProcessorException("context_overflow", `the irreducible window (system, tools, the head's record) is ${size} characters against a window of ${limits.contextWindow}`)
  return { system, tools, messages, handles: handlesOf(visible), size }
}
