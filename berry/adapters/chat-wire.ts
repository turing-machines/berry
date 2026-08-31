import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Call, Completion } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import type { Context, MessageBlock } from "../processor/compile.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Listener } from "../model/model.ts"

const json = new CanonicalCodec()
const completionOf = (stop: Completion["stop"], content: Completion["content"], calls: readonly Call[]): Completion =>
  calls.length === 0 ? { stop, content } : calls.length === 1 ? { stop, content, call: calls[0] as Call } : { stop, content, calls }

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

/** THE PENDING RECEIPT — the wire's one truthful answer for a slot whose
 * result has not landed: the slot is the future and `pending` is its
 * state. The record shows the launch and no landing; re-spelling the call
 * as prose instead taught a model its own launch was an unexecuted plan
 * (measured: a word between launch and landing made it reissue the whole
 * bundle). */
const PENDING_RECEIPT = json.stringify({ pending: true })

/** THE CARRIER — how a payload the window names reaches a provider: the adapter reads the bytes from memory
 * by the descriptor's name and renders them as the dialect's part for that media type under the model's modalities —
 * or nothing, when the model does not read that kind (its stated line in the words stands). The chat dialect carries
 * such parts in USER messages alone: a user message with parts sends a content array, and a part beside a tool result
 * follows the bundle it answers as a user message of its own — delivered information, the way an unpaired result
 * arrives. */
export type Carrier = (payload: Extract<MessageBlock, { type: "payload" }>) => Json | undefined

/** The chat dialect's carrier over a memory: `image/*` rides as an `image_url` data URI and `video/*` as a
 * `video_url` data URI (the router dialect's stated video shape) when the model's input modalities include that
 * kind; every other kind, or a model that does not read it, carries nothing. */
const carrierOf = (inputModalities: readonly string[], memory: Memory): Carrier => (payload) => {
  const kind = payload.mediaType.startsWith("image/") ? "image" : payload.mediaType.startsWith("video/") ? "video" : undefined
  if (kind === undefined || !inputModalities.includes(kind)) return undefined
  let bytes: Uint8Array
  try {
    bytes = Payload.open(memory, payload.descriptor).bytes()
  } catch {
    return undefined
  }
  const url = `data:${payload.mediaType};base64,${Buffer.from(bytes).toString("base64")}`
  return kind === "image" ? { type: "image_url", image_url: { url } } : { type: "video_url", video_url: { url } }
}

const partsOf = (blocks: readonly MessageBlock[], carry: Carrier): Json[] =>
  blocks.flatMap((held) => {
    if (held.type !== "payload") return []
    const part = carry(held)
    return part === undefined ? [] : [part]
  })
const userContent = (text: string, parts: readonly Json[]): Json => (parts.length === 0 ? text : [...(text === "" ? [] : [{ type: "text", text }]), ...parts])

const addressWord = (context: Context, address: Context["system"]["address"]): string => {
  const word = [...context.addresses].find(([, held]) => held.equals(address))?.[0]
  if (word === undefined) throw new Error(`context message address is not visible: ${address}`)
  return word
}

const addressed = (context: Context, address: Context["system"]["address"], content: string): string => {
  const column = `[${addressWord(context, address)}]`
  return content === "" ? column : `${column} ${content}`
}

/**
 * Render the compiled window onto the wire. THE DIALECT PAIRS BY ADJACENCY:
 * an assistant's tool_calls must be followed by their tool messages, and a
 * tool message must follow its call. The window may begin mid-pair (the
 * base moved past the call) or hold a call still unanswered: an unpaired call
 * keeps its wire pair — the pending receipt answers it — and an unpaired
 * result, including a frame return whose call was answered earlier by its
 * launch receipt, arrives as delivered information in a user message. The
 * window tells the line's story in time order without pretending that a
 * Processor-authored return is World input.
 */
const wireMessages = (context: Context, carry: Carrier = () => undefined): readonly WireMessage[] => {
  const out: WireMessage[] = []
  // the model's own thinking rides back only on the window's LAST assistant
  // message — the open tool bundle it must continue; older reasoning is the
  // provider's to discard and the wire does not carry it twice
  let lastAssistant: { at: number; reasoning: Json } | undefined
  if (context.system.text !== "") out.push({ role: "system", content: addressed(context, context.system.address, context.system.text) })
  // THE ARGUMENT OPENS THE CONVERSATION: the task the record carries speaks
  // as the first user turn — the shape a chat model was trained to receive —
  // beside its standing statement in the system words.
  if (context.argument !== undefined) out.push({ role: "user", content: addressed(context, context.argument.address, context.argument.text) })
  // the open bundle: the last assistant message's calls not yet answered on the wire, by wire id
  let open: { at: number; calls: Map<string, { name: string; args: Json }> } | undefined
  // payloads loaded by the open bundle's results: delivered as one user message once the bundle is answered, so the
  // dialect's adjacency (assistant tool_calls, then its tool messages, unbroken) holds
  let pending: Json[] = []
  let pendingAddresses: Context["messages"][number]["address"][] = []
  const deliver = (): void => {
    if (pending.length === 0) return
    const columns = [...new Map(pendingAddresses.map((address) => [address.value, addressed(context, address, "")])).values()].join("\n")
    out.push({ role: "user", content: userContent(columns, pending) })
    pending = []
    pendingAddresses = []
  }
  const settle = (): void => {
    deliver()
    if (open !== undefined) {
      for (const id of open.calls.keys()) out.push({ role: "tool", tool_call_id: id, content: PENDING_RECEIPT })
    }
    open = undefined
  }
  for (const message of context.messages) {
    if (message.role === "user") {
      settle()
      out.push({ role: "user", content: userContent(addressed(context, message.address, textOfBlocks(message.blocks)), partsOf(message.blocks, carry)) })
    } else if (message.role === "assistant") {
      settle()
      const text = textOfBlocks(message.blocks)
      const uses = message.blocks.filter((held): held is Extract<MessageBlock, { type: "tool_use" }> => held.type === "tool_use")
      const tool_calls = uses.map((held): Json => ({ id: wireIdOf(held.id), type: "function", function: { name: held.name, arguments: json.stringify(held.args ?? {}) } }))
      out.push({ role: "assistant", content: addressed(context, message.address, text), ...(tool_calls.length === 0 ? {} : { tool_calls }) })
      lastAssistant = message.reasoning === undefined ? undefined : { at: out.length - 1, reasoning: message.reasoning }
      open = uses.length === 0 ? undefined : { at: out.length - 1, calls: new Map(uses.map((held) => [wireIdOf(held.id), { name: held.name, args: held.args }])) }
    } else {
      for (const held of message.blocks) {
        if (held.type !== "tool_result") continue
        const id = wireIdOf(held.tool_use_id)
        if (open !== undefined && open.calls.has(id)) {
          out.push({ role: "tool", tool_call_id: id, content: addressed(context, message.address, held.content) })
          open.calls.delete(id)
        } else {
          settle()
          out.push({ role: "user", content: addressed(context, message.address, held.content) }) // the window begins mid-pair: delivered information, not a wire pair
        }
      }
      const carried = partsOf(message.blocks, carry)
      pending.push(...carried) // the loaded payload itself: delivered after the bundle it answers
      if (carried.length > 0) pendingAddresses.push(message.address)
      if (open === undefined || open.calls.size === 0) deliver()
    }
  }
  settle()
  if (lastAssistant !== undefined) (out[lastAssistant.at] as WireMessage)["reasoning_details"] = lastAssistant.reasoning
  // THE DIALECT IS A CONVERSATION: a record with no argument and no words
  // yet renders as a system message alone, and an endpoint may refuse the
  // empty conversation (measured 2026-08-28: MiniMax, "chat content is
  // empty"). The opening turn is the system's own column — the record
  // stands there; no words are invented.
  if (!out.some((held) => held["role"] !== "system")) out.push({ role: "user", content: addressed(context, context.system.address, "") })
  return out
}

/** The step's tool definitions, projected as the dialect's functions. */
const wireTools = (tools: readonly ToolDefinition[]): readonly Json[] =>
  tools.map((held) => ({ type: "function", function: { name: held.name, description: held.description, parameters: held.parameters } }) as unknown as Json)

/** The address column on the wire: the compile heads every message with its
 * record's address, `[#<12 hex>] `, and only the machine writes it. The
 * stream fold strips a mimicked leading column from a model's own words
 * before the first delta reaches the watch, so the echo class dies at the
 * one reader of the stream instead of polluting memory (the measured
 * class: a model that opens its answer with the column it was shown). A
 * bare token at byte zero is the echo even when a provider drops the
 * separator before the first output token. */
const COLUMN_WORD = "(?:[0-9a-f]{12}|…|\\.\\.\\.)"
const COLUMN = new RegExp(`^\\[#${COLUMN_WORD}\\](?:\\r?\\n|[ \\t])?`, "i")
const BARE_COLUMN = new RegExp(`^\\[#${COLUMN_WORD}\\]`, "i")
const COLUMN_PREFIX = /^\[#?[0-9a-f]{0,12}\]?$/i
const PLACEHOLDER_COLUMNS = ["[#…]", "[#...]"] as const
/** THE WORDS BEGIN AT THEIR FIRST CHARACTER: leading whitespace is no
 * word — the blank lines a provider leaves where a think wrapper was cut,
 * a model's opening newline — and neither is a mimicked column. The same
 * law at the payload's reader, after every provider scrub: a reasoning
 * model that opens with a think wrapper puts its mimicked column past
 * byte zero, where the stream fold cannot see it; a model that mimics the
 * column writes one, two, three — whitespace and columns at the start,
 * in any order, all die. */
const COLUMNS_AT_START = new RegExp(`^(?:\\s+|\\[#${COLUMN_WORD}\\])+`, "i")

/**
 * THE STREAM FOLD: the dialect's chunks into the ONE payload shape
 * readCompletion reads — text deltas concatenate, a tool call's fragments
 * join by their slot index, the finish reason is the last one stated,
 * usage is the provider's final word. Every text delta reaches the model's
 * watch as it arrives (the transient; the record is what the fold
 * assembled — never what was watched). Reasoning is aliveness, never
 * words: its running size reaches the watch, and it never enters the
 * spoken content — whether the provider sends it as a `reasoning` field or
 * LEAKS it into the content inside a think wrapper (`<think>…</think>`,
 * `<mm:think>…`, a dangling closing tag whose opening half the provider
 * stripped): the wrapper and what it holds are reasoning here too, so
 * the watch never sees them as words, and the address column is read at
 * the start of the WORDS — after any wrapper. The provider's
 * `reasoning_details` record is the ONE carried form: reassembled by slot
 * index exactly as tool-call fragments are and kept verbatim on the
 * completion, so the next request can hand the model its own thinking
 * back instead of forcing it to think the whole task again. A delta
 * field nobody consumed is counted by name and handed back, so the
 * caller can warn at the end — a silently vanished channel is the same
 * lie as a silent empty success.
 */
const foldStream = async (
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
      const forming = COLUMN_PREFIX.test(gateBuffer) || PLACEHOLDER_COLUMNS.some((column) => column.startsWith(gateBuffer))
      if (!final && (gateBuffer === "" || forming)) return // nothing yet, or a column still forming: hold
      const column = COLUMN.exec(gateBuffer)
      const bare = BARE_COLUMN.exec(gateBuffer)
      if (column !== null && bare !== null && column[0].length === bare[0].length) {
        gateBuffer = gateBuffer.slice(bare[0].length)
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
  // the provider's reasoning record, reassembled by slot index exactly as the
  // tool-call fragments are: string fields concatenate, the rest is last-word
  const details = new Map<number, { [field: string]: Json }>()
  let finish: Json = null
  let usage: Json | undefined
  const unconsumed: { [field: string]: number } = {}
  for await (const chunk of chunks) {
    const root = CanonicalCodec.isRecord(chunk) ? chunk : {}
    if (CanonicalCodec.isRecord(root["usage"])) usage = root["usage"]
    const choices = root["choices"]
    const choice = Array.isArray(choices) && CanonicalCodec.isRecord(choices[0]) ? choices[0] : undefined
    if (choice === undefined) continue
    const delta = CanonicalCodec.isRecord(choice["delta"]) ? choice["delta"] : {}
    for (const [field, value] of Object.entries(delta)) {
      if (value === null || field === "role" || field === "refusal") continue // the dialect's chrome
      if (field === "content") {
        if (typeof value === "string" && value !== "") appendText(value)
      } else if (field === "tool_calls") {
        for (const [at, held] of (Array.isArray(value) ? value : []).entries()) {
          if (!CanonicalCodec.isRecord(held)) continue
          const index = typeof held["index"] === "number" ? held["index"] : at
          const slot = calls.get(index) ?? { name: "", arguments: "" }
          if (typeof held["id"] === "string") slot.id = held["id"]
          const fn = CanonicalCodec.isRecord(held["function"]) ? held["function"] : {}
          if (typeof fn["name"] === "string") slot.name += fn["name"]
          if (typeof fn["arguments"] === "string") slot.arguments += fn["arguments"]
          calls.set(index, slot)
          listener?.({ kind: "call", name: slot.name, chars: slot.arguments.length }) // the call as it forms: its name and the volume of its arguments
        }
      } else if (field === "reasoning" || field === "reasoning_content") {
        if (typeof value === "string") thought(value.length)
      } else if (field === "reasoning_details") {
        for (const [at, held] of (Array.isArray(value) ? value : []).entries()) {
          if (!CanonicalCodec.isRecord(held)) continue
          const index = typeof held["index"] === "number" ? held["index"] : at
          const slot = details.get(index) ?? {}
          for (const [name, piece] of Object.entries(held)) {
            if (piece === null) continue
            const grown = typeof piece === "string" && (name === "text" || name === "data" || name === "summary")
              ? `${typeof slot[name] === "string" ? slot[name] as string : ""}${piece}`
              : piece
            slot[name] = grown
          }
          details.set(index, slot)
        }
      } else {
        unconsumed[field] = (unconsumed[field] ?? 0) + 1
      }
    }
    if (typeof choice["finish_reason"] === "string") finish = choice["finish_reason"]
  }
  appendText("", true)
  const tool_calls = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, held]): Json => ({ ...(held.id === undefined ? {} : { id: held.id }), type: "function", function: { name: held.name, arguments: held.arguments } }))
  const reasoning_details = [...details.entries()].sort(([a], [b]) => a - b).map(([, held]) => held as Json)
  const message: Json = {
    role: "assistant",
    content: content === "" ? null : content,
    ...(tool_calls.length === 0 ? {} : { tool_calls }),
    ...(reasoning_details.length === 0 ? {} : { reasoning_details }),
  }
  return { payload: { choices: [{ index: 0, message, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) }, unconsumed }
}

/**
 * Read a vendor completion into Memory's grammar. Every dialect word
 * dies here: a turn that ended (stop, tool_calls) is `halt` — with the
 * bundle of calls the model issued, in its own order; a turn the wire cut
 * at the output cap is a terminal `trap` leading with
 * `{ fault: "max_tokens" }`; a refusal by the provider's
 * filter is `policy`. Arguments that are not JSON ride as the raw string —
 * the processor's parse states on the fault (parse_failure), never a
 * handler. Vendor QUIRKS do not live here — a provider's own
 * noise dies in that provider's adapter, and the stream fold is the one
 * reader of the raw text, before this reader.
 */
/** THE TRAILING CALL: a degraded wire sometimes lands the model's call in
 * the words — no tool_calls at all, the text ending with `<tool> {json}`
 * on its own line. The intent is unambiguous and dies silently otherwise
 * (a session once idled at its judge: the call arrived as prose, the
 * machine lawfully halted, the work stood unfinished), so the one reader
 * of the wire reads it charitably: the tail lifts into the call it
 * spells and the words keep what stood before it. Tail-anchored, own
 * line, whole parsed JSON — an inline example after a colon or inside a
 * fence never matches. */
const TRAILING_CALL = /(?:^|\n)([a-z][a-z0-9_]{0,63}) (\{[\s\S]*\})\s*$/
const liftTrailingCall = (spoken: string): Readonly<{ text: string; call?: Call }> => {
  const match = TRAILING_CALL.exec(spoken)
  if (match === null) return { text: spoken }
  try {
    const args = JSON.parse(match[2] as string) as Json
    if (!CanonicalCodec.isRecord(args)) return { text: spoken }
    return { text: spoken.slice(0, match.index).trimEnd(), call: { tool: match[1] as string, args } }
  } catch {
    return { text: spoken }
  }
}

const readCompletion = (payload: Json): Completion => {
  const root = CanonicalCodec.isRecord(payload) ? payload : {}
  const choices = root["choices"]
  const choice = Array.isArray(choices) && choices.length > 0 ? choices[0] : undefined
  const held = CanonicalCodec.isRecord(choice) ? choice : {}
  const message = CanonicalCodec.isRecord(held["message"]) ? held["message"] : {}

  const spoken = typeof message["content"] === "string" ? message["content"].replace(COLUMNS_AT_START, "") : ""
  const content: { kind: "text"; text: string }[] = spoken === "" ? [] : [{ kind: "text", text: spoken }]
  const detailed = message["reasoning_details"]
  const carried = Array.isArray(detailed) && detailed.length > 0 ? { reasoning: detailed as Json } : {}

  const reason = held["finish_reason"]
  if (reason === "length") return { stop: "trap", content: [{ kind: "json", value: { fault: "max_tokens" } }, ...content], ...carried }
  if (reason === "content_filter") return { stop: "policy", content, ...carried }

  const wireCalls = message["tool_calls"]
  if (Array.isArray(wireCalls) && wireCalls.length > 0) {
    // THE BUNDLE: every tool call the model issued, in its own order —
    // one reads as the lone `call` grammar, several as `calls`
    const bundle = wireCalls.map((item): Call => {
      const call = CanonicalCodec.isRecord(item) ? item : {}
      const fn = CanonicalCodec.isRecord(call["function"]) ? call["function"] : {}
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
    return { ...completionOf("halt", content, bundle), ...carried }
  }
  const lifted = liftTrailingCall(spoken)
  if (lifted.call !== undefined) {
    const words: { kind: "text"; text: string }[] = lifted.text === "" ? [] : [{ kind: "text", text: lifted.text }]
    return { ...completionOf("halt", words, [lifted.call]), ...carried }
  }
  return { stop: "halt", content, ...carried }
}

/** The one mapping between a compiled context and provider chat notation
 * (§9). Each member IS the module's one spelling — no delegating hop. */
export class ChatWire {
  static readonly carrier = carrierOf
  static readonly messages = wireMessages
  static readonly tools = wireTools
  static readonly fold = foldStream
  static readonly completion = readCompletion
}
