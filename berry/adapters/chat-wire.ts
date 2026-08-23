import type { Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Call, Completion } from "../tape/block.ts"
import { completionOf } from "../tape/block.ts"
import type { Context, MessageBlock } from "../processor/compile.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes, payloadOf } from "../tape/blob-store.ts"
import type { ToolDefinition } from "../processor/tools.ts"
import type { Listener } from "../model/model.ts"

/**
 * The chat dialect, transport-free: the one translation between the
 * compiled window (processor/compile.ts) and the chat-completions wire —
 * vendor notations die here and the machine never sees them. The step's
 * tool definitions project as wire tools; a call pairs with its result by
 * the id the compile assigned (the record's address and the bundle slot),
 * written in the dialect's own alphabet. Vendor adapters (openai,
 * openrouter) carry this dialect over their own official libraries.
 */

type WireMessage = { [key: string]: Json }

/** The compile's tool_use id (`#<12 hex>:<slot>`) in the wire's alphabet —
 * providers bound ids to [A-Za-z0-9_-]. Assigned by the compile, never by
 * the wire; the wire's own ids are never read back. */
const wireIdOf = (id: string): string => `call_${id.replace(/^#/, "").replace(":", "_")}`

const textOfBlocks = (blocks: readonly MessageBlock[]): string =>
  blocks
    .filter((held): held is Extract<MessageBlock, { type: "text" }> => held.type === "text")
    .map((held) => held.text)
    .join("\n")

/** One call as words — the notation an unpaired call writes itself in. */
const wordsOfCall = (name: string, input: Json): string => `${name} ${JSON.stringify(input)}`

/** THE CARRIER — how a payload the window names rides the wire: the adapter, a device, reads the bytes off memory
 * by the descriptor's name and renders them as the dialect's part for that media type under the model's modalities —
 * or nothing, when the model does not read that kind (its stated line in the words stands). The chat dialect carries
 * such parts in USER messages alone: a user message with parts sends a content array, and a part beside a tool result
 * follows the bundle it answers as a user message of its own — delivered information, the way an unpaired result
 * arrives. */
export type Carrier = (payload: Extract<MessageBlock, { type: "payload" }>) => Json | undefined

/** The chat dialect's carrier over a memory: `image/*` rides as an `image_url` data URI when the model reads images;
 * every other kind, or a model that reads text alone, carries nothing. */
export const carrierOf = (reads: readonly string[], memory: Readonly<{ read: BlockReader; leaves: Pick<BlobStore, "read" | "has"> }>): Carrier => (payload) => {
  if (!payload.mediaType.startsWith("image/") || !reads.includes("image")) return undefined
  const block = memory.read(payload.descriptor)
  if (block?.body.kind !== "bytes" || !block.body.chunks.every((chunk) => memory.leaves.has(chunk.leaf))) return undefined
  const bytes = concatBytes([...payloadOf(memory.leaves, block.body)])
  return { type: "image_url", image_url: { url: `data:${payload.mediaType};base64,${Buffer.from(bytes).toString("base64")}` } }
}

const partsOf = (blocks: readonly MessageBlock[], carry: Carrier): Json[] =>
  blocks.flatMap((held) => {
    if (held.type !== "payload") return []
    const part = carry(held)
    return part === undefined ? [] : [part]
  })
const userContent = (text: string, parts: readonly Json[]): Json => (parts.length === 0 ? text : [...(text === "" ? [] : [{ type: "text", text }]), ...parts])

/**
 * Render the compiled window onto the wire. THE DIALECT PAIRS BY ADJACENCY:
 * an assistant's tool_calls must be followed by their tool messages, and a
 * tool message must follow its call. The window may begin mid-pair (the
 * base moved past the call) or hold a call still unanswered (a closed
 * call's frame is the child's first record; its result comes after the
 * child returns): an unpaired call writes itself as the assistant's words,
 * an unpaired result arrives as delivered information — a user message.
 */
export const wireMessages = (context: Context, carry: Carrier = () => undefined): readonly WireMessage[] => {
  const out: WireMessage[] = []
  if (context.system !== "") out.push({ role: "system", content: context.system })
  // the open bundle: the last assistant message's calls not yet answered on the wire, by wire id
  let open: { at: number; calls: Map<string, { name: string; input: Json }> } | undefined
  // payloads loaded by the open bundle's results: delivered as one user message once the bundle is answered, so the
  // dialect's adjacency (assistant tool_calls, then its tool messages, unbroken) holds
  let pending: Json[] = []
  const deliver = (): void => {
    if (pending.length === 0) return
    out.push({ role: "user", content: userContent("", pending) })
    pending = []
  }
  const settle = (): void => {
    deliver()
    if (open !== undefined && open.calls.size > 0) {
      const assistant = out[open.at] as WireMessage
      const answered = (assistant["tool_calls"] as Json[]).filter((held) => !open!.calls.has((held as { id: string }).id))
      const words = [...open.calls.values()].map((held) => wordsOfCall(held.name, held.input))
      assistant["content"] = [assistant["content"], ...words].filter((held) => typeof held === "string" && held !== "").join("\n")
      if (answered.length === 0) delete assistant["tool_calls"]
      else assistant["tool_calls"] = answered
    }
    open = undefined
  }
  for (const message of context.messages) {
    if (message.role === "user") {
      settle()
      out.push({ role: "user", content: userContent(textOfBlocks(message.blocks), partsOf(message.blocks, carry)) })
    } else if (message.role === "assistant") {
      settle()
      const text = textOfBlocks(message.blocks)
      const uses = message.blocks.filter((held): held is Extract<MessageBlock, { type: "tool_use" }> => held.type === "tool_use")
      const tool_calls = uses.map((held): Json => ({ id: wireIdOf(held.id), type: "function", function: { name: held.name, arguments: JSON.stringify(held.input ?? {}) } }))
      out.push({ role: "assistant", content: text === "" ? null : text, ...(tool_calls.length === 0 ? {} : { tool_calls }) })
      open = uses.length === 0 ? undefined : { at: out.length - 1, calls: new Map(uses.map((held) => [wireIdOf(held.id), { name: held.name, input: held.input }])) }
    } else {
      for (const held of message.blocks) {
        if (held.type !== "tool_result") continue
        const id = wireIdOf(held.tool_use_id)
        if (open !== undefined && open.calls.has(id)) {
          out.push({ role: "tool", tool_call_id: id, content: held.content })
          open.calls.delete(id)
        } else {
          settle()
          out.push({ role: "user", content: held.content }) // the window begins mid-pair: delivered information, not a wire pair
        }
      }
      pending.push(...partsOf(message.blocks, carry)) // the loaded payload itself: delivered after the bundle it answers
      if (open === undefined || open.calls.size === 0) deliver()
    }
  }
  settle()
  return out
}

/** The step's tool definitions, projected as the dialect's functions. */
export const wireTools = (tools: readonly ToolDefinition[]): readonly Json[] =>
  tools.map((held) => ({ type: "function", function: { name: held.name, description: held.description, parameters: held.parameters } }) as unknown as Json)

/** The address column on the wire: the compile heads every message with its
 * record's address, `[#<12 hex>] `, and only the machine writes it. The
 * stream fold strips a mimicked leading column from a model's own words
 * before the first delta reaches the watch, so the echo class dies at the
 * one reader of the stream instead of polluting the tape (the measured
 * class: a model that opens its answer with the column it was shown). A
 * bare token at byte zero is the echo even when a provider drops the
 * separator before the first output token. */
const COLUMN = /^\[#[0-9a-f]{12}\](?:\r?\n|[ \t])?/i
const COLUMN_PREFIX = /^\[#?[0-9a-f]{0,12}\]?$/i
const COLUMN_CHARS = 15
/** THE WORDS BEGIN AT THEIR FIRST CHARACTER: leading whitespace is no
 * word — the blank lines a provider leaves where a think wrapper was cut,
 * a model's opening newline — and neither is a mimicked column. The same
 * law at the payload's reader, after every provider scrub: a reasoning
 * model that opens with a think wrapper puts its mimicked column past
 * byte zero, where the stream fold cannot see it; a model that mimics the
 * column writes one, two, three — whitespace and columns at the start,
 * in any order, all die. */
const COLUMNS_AT_START = /^(?:\s+|\[#[0-9a-f]{12}\])+/i

/**
 * THE STREAM FOLD: the dialect's chunks into the ONE payload shape
 * readCompletion reads — text deltas concatenate, a tool call's fragments
 * join by their slot index, the finish reason is the last one stated,
 * usage is the provider's final word. Every text delta reaches the model's
 * watch as it arrives (the transient; the record is what the fold
 * assembled — never what was watched). Reasoning is aliveness, never
 * content: its running size reaches the watch, and it never enters the
 * payload — whether the provider sends it as a `reasoning` field or LEAKS
 * it into the content inside a think wrapper (`<think>…</think>`,
 * `<mm:think>…`, a dangling closing tag whose opening half the provider
 * stripped): the wrapper and what it holds are reasoning here too, so
 * neither the watch nor the record ever sees them, and the address
 * column is read at the start of the WORDS — after any wrapper. A delta
 * field nobody consumed is counted by name and handed back, so the
 * caller can warn at the end — a silently vanished channel is the same
 * lie as a silent empty success.
 */
export const foldStream = async (
  chunks: AsyncIterable<Json>,
  listener?: Listener,
): Promise<Readonly<{ payload: Json; unconsumed: Readonly<{ [field: string]: number }> }>> => {
  let content = ""
  let reasoning = 0
  // the think wrapper's state: inside it, bytes are reasoning until the closing tag
  let thinking = false
  let textBuffer = ""
  // the column gate's state at the start of the words
  let textPrefix: "candidate" | "separator" | "content" = "candidate"
  let gateBuffer = ""
  const OPEN = /<([a-z]+:)?think>/i
  const CLOSE = /<\/([a-z]+:)?think>/i
  const DANGLING = /^\s*<\/([a-z]+:)?think>/i
  /** the tail that may still grow into a think tag, held back until the next delta */
  const heldTag = (text: string): number => {
    const at = text.lastIndexOf("<")
    if (at < 0 || text.length - at > 12) return 0
    return /^<\/?(?:[a-z]+:?)?(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$/i.test(text.slice(at)) ? text.length - at : 0
  }
  const thought = (chars: number): void => {
    if (chars <= 0) return
    reasoning += chars
    listener?.({ kind: "reasoning", chars: reasoning })
  }
  /** words through the column gate onto the watch and into the payload */
  const speak = (piece: string, final: boolean): void => {
    gateBuffer += piece
    if (textPrefix === "candidate") {
      gateBuffer = gateBuffer.replace(/^\s+/, "") // the words begin at their first character: leading whitespace is no word
      if (!final && (gateBuffer === "" || (gateBuffer.length < COLUMN_CHARS && COLUMN_PREFIX.test(gateBuffer)))) return // nothing yet, or a column still forming: hold
      const column = COLUMN.exec(gateBuffer)
      if (column !== null && column[0].length === COLUMN_CHARS) {
        gateBuffer = gateBuffer.slice(COLUMN_CHARS)
        textPrefix = "separator"
      } else if (column !== null) {
        gateBuffer = gateBuffer.slice(column[0].length)
        textPrefix = "candidate" // a column died: the words begin after it, where another echo may stand — the gate reads again
        speak("", final)
        return
      } else {
        textPrefix = "content"
      }
    }
    if (textPrefix === "separator") {
      if (!final && (gateBuffer === "" || gateBuffer === "\r")) return
      gateBuffer = gateBuffer.replace(/^(?:\r?\n|[ \t])/, "")
      textPrefix = "candidate" // the words begin after the column's separator, where another echo may stand — the gate reads again
      speak("", final)
      return
    }
    if (textPrefix === "content" && gateBuffer !== "") {
      content += gateBuffer
      listener?.({ kind: "delta", text: gateBuffer })
      gateBuffer = ""
    }
  }
  const appendText = (value: string, final = false): void => {
    textBuffer += value
    for (;;) {
      if (thinking) {
        const close = CLOSE.exec(textBuffer)
        if (close !== null) {
          thought(close.index)
          textBuffer = textBuffer.slice(close.index + close[0].length)
          thinking = false
          if (content === "") textPrefix = "candidate" // the words begin after the wrapper: the column is read there
          continue
        }
        const keep = final ? 0 : heldTag(textBuffer)
        thought(textBuffer.length - keep)
        textBuffer = textBuffer.slice(textBuffer.length - keep)
        return
      }
      if (content === "" && gateBuffer === "") {
        const dangling = DANGLING.exec(textBuffer)
        if (dangling !== null) {
          textBuffer = textBuffer.slice(dangling[0].length)
          continue
        }
      }
      const open = OPEN.exec(textBuffer)
      if (open !== null) {
        speak(textBuffer.slice(0, open.index), true) // the words before the wrapper are whole
        textBuffer = textBuffer.slice(open.index + open[0].length)
        thinking = true
        continue
      }
      const keep = final ? 0 : heldTag(textBuffer)
      const ready = textBuffer.slice(0, textBuffer.length - keep)
      textBuffer = textBuffer.slice(textBuffer.length - keep)
      if (ready !== "" || final) speak(ready, final && keep === 0)
      return
    }
  }
  const calls = new Map<number, { id?: string; name: string; arguments: string }>()
  let finish: Json = null
  let usage: Json | undefined
  const unconsumed: { [field: string]: number } = {}
  for await (const chunk of chunks) {
    const root = isJsonRecord(chunk) ? chunk : {}
    if (isJsonRecord(root["usage"])) usage = root["usage"]
    const choices = root["choices"]
    const choice = Array.isArray(choices) && isJsonRecord(choices[0]) ? choices[0] : undefined
    if (choice === undefined) continue
    const delta = isJsonRecord(choice["delta"]) ? choice["delta"] : {}
    for (const [field, value] of Object.entries(delta)) {
      if (value === null || field === "role" || field === "refusal") continue // the dialect's chrome
      if (field === "content") {
        if (typeof value === "string" && value !== "") appendText(value)
      } else if (field === "tool_calls") {
        for (const [at, held] of (Array.isArray(value) ? value : []).entries()) {
          if (!isJsonRecord(held)) continue
          const index = typeof held["index"] === "number" ? held["index"] : at
          const slot = calls.get(index) ?? { name: "", arguments: "" }
          if (typeof held["id"] === "string") slot.id = held["id"]
          const fn = isJsonRecord(held["function"]) ? held["function"] : {}
          if (typeof fn["name"] === "string") slot.name += fn["name"]
          if (typeof fn["arguments"] === "string") slot.arguments += fn["arguments"]
          calls.set(index, slot)
          listener?.({ kind: "call", name: slot.name, chars: slot.arguments.length }) // the call as it forms: its name and the volume of its arguments
        }
      } else if (field === "reasoning" || field === "reasoning_content") {
        if (typeof value === "string") thought(value.length)
      } else if (field !== "reasoning_details") {
        unconsumed[field] = (unconsumed[field] ?? 0) + 1
      }
    }
    if (typeof choice["finish_reason"] === "string") finish = choice["finish_reason"]
  }
  appendText("", true)
  const tool_calls = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, held]): Json => ({ ...(held.id === undefined ? {} : { id: held.id }), type: "function", function: { name: held.name, arguments: held.arguments } }))
  const message: Json = { role: "assistant", content: content === "" ? null : content, ...(tool_calls.length === 0 ? {} : { tool_calls }) }
  return { payload: { choices: [{ index: 0, message, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) }, unconsumed }
}

/**
 * Read a vendor completion into the tape's grammar. Every dialect word
 * dies here: a turn that ended (stop, tool_calls) is `halt` — with the
 * bundle of calls the model issued, in its own order; a turn the wire cut
 * at the output cap is `trap` leading with `{ fault: "max_tokens" }` (the
 * processor reads it as output_overflow); a refusal by the provider's
 * filter is `policy`. Arguments that are not JSON ride as the raw string —
 * the processor's parse states on the fault (parse_failure), never a
 * handler. Vendor QUIRKS do not live here — a provider's own
 * noise dies in that provider's adapter, and the stream fold is the one
 * reader of the raw text, before this reader.
 */
export const readCompletion = (payload: Json): Completion => {
  const root = isJsonRecord(payload) ? payload : {}
  const choices = root["choices"]
  const choice = Array.isArray(choices) && choices.length > 0 ? choices[0] : undefined
  const held = isJsonRecord(choice) ? choice : {}
  const message = isJsonRecord(held["message"]) ? held["message"] : {}

  const spoken = typeof message["content"] === "string" ? message["content"].replace(COLUMNS_AT_START, "") : ""
  const content: { kind: "text"; text: string }[] = spoken === "" ? [] : [{ kind: "text", text: spoken }]

  const reason = held["finish_reason"]
  if (reason === "length") return { stop: "trap", content: [{ kind: "json", value: { fault: "max_tokens" } }, ...content] }
  if (reason === "content_filter") return { stop: "policy", content }

  const wireCalls = message["tool_calls"]
  if (Array.isArray(wireCalls) && wireCalls.length > 0) {
    // THE BUNDLE: every tool call the model issued, in its own order —
    // one reads as the lone `call` grammar, several as `calls`
    const bundle = wireCalls.map((item): Call => {
      const call = isJsonRecord(item) ? item : {}
      const fn = isJsonRecord(call["function"]) ? call["function"] : {}
      const written = typeof fn["name"] === "string" ? fn["name"] : ""
      const tool = written.replace(/^(functions?[./]|tools[./])/, "") // tools/<name> and <name> are the same tool
      let args: Json = null
      const raw = fn["arguments"]
      if (typeof raw === "string") {
        try {
          args = JSON.parse(raw) as Json
        } catch {
          args = raw // the processor's parse states on the fault
        }
      } else if (raw !== undefined) {
        args = raw
      }
      return { tool, args }
    })
    return completionOf("halt", content, bundle)
  }
  return { stop: "halt", content }
}
