import type { Hash, Json } from "../tape/hash.ts"
import type { Block, Content } from "../tape/block.ts"
import { callsOf, contentOfBody, recordOfContent } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { range } from "../tape/closure.ts"
import type { Registers } from "./registers.ts"
import { namesOf } from "./registers.ts"
import type { Handles } from "./handles.ts"
import { collapse, handleOf, handlesOf } from "./handles.ts"
import type { ToolDefinition } from "./tools.ts"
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
 */
export type MessageBlock =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "tool_use"; id: string; name: string; input: Json }>
  | Readonly<{ type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }>

export type Message = Readonly<{ role: "user" | "assistant" | "tool"; blocks: readonly MessageBlock[] }>

export type Context = Readonly<{ system: string; tools: readonly ToolDefinition[]; messages: readonly Message[]; handles: Handles; size: number }>

export type CompilePolicy = Readonly<{ truncation: "collapse-oldest" }>

const textOf = (content: Content, read: BlockReader, expand: boolean): string =>
  content
    .map((part) => {
      if (part.kind === "text") return part.text
      if (part.kind === "json") return JSON.stringify(part.value)
      const block = read(part.block)
      if (block === undefined) return `[${handleOf(part.block)}]`
      // a loaded block expands one level (its own block parts stay collapsed); anything else stands as its handle
      return expand ? textOf(contentOfBody(block.body), read, false) : collapse(block)
    })
    .join("")

/** Every rendered record shows its own handle first: the window's Env is
 * the list of visible names, and the executor must be able to designate
 * any rendered record (set_base, load) — so the handle is written, never
 * guessed. */
const headed = (block: Block, text: string): string => `[${handleOf(block.id)}] ${text}`

const messageOf = (block: Block, read: BlockReader): Message | undefined => {
  const body = block.body
  if (body.kind === "input") return { role: "user", blocks: [{ type: "text", text: headed(block, textOf(body.content, read, false)) }] }
  if (body.kind === "output") {
    const text = textOf(body.completion.content, read, false)
    const uses = callsOf(body.completion).map((call, at): MessageBlock => ({ type: "tool_use", id: `${handleOf(block.id)}:${at}`, name: call.tool, input: call.args }))
    return { role: "assistant", blocks: [{ type: "text", text: headed(block, text) }, ...uses] }
  }
  if (body.kind === "result") {
    const call = read(body.call)
    const use = call?.body.kind === "output" ? callsOf(call.body.completion)[body.at ?? 0] : undefined
    const error = recordOfContent(body.content)?.["error"]
    // a load's answer and a closed call's result expand one level into the window: the value, not a pointer to it
    const content = headed(block, textOf(body.content, read, use?.tool === "load" || use?.tool === "call"))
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
      const asked = call !== undefined && typeof call.args === "object" && call.args !== null && !Array.isArray(call.args) ? (call.args as { readonly system?: unknown }).system : undefined
      if (typeof asked === "string") return asked
    }
  }
  const tagBlock = read(registers.tag)
  return tagBlock === undefined ? "" : textOf(contentOfBody(tagBlock.body), read, false)
}

const sizeOf = (system: string, tools: readonly ToolDefinition[], messages: readonly Message[]): number =>
  system.length + JSON.stringify(tools).length + JSON.stringify(messages).length

export const compile = (read: BlockReader, registers: Registers, tools: readonly ToolDefinition[], policy: CompilePolicy, limits: Limits): Context => {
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
    const message = messageOf(block, read)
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
