import { decodeUtf8, encodeUtf8 } from "../utils/utf8.ts"
import { equalBytes } from "../utils/bytes.ts"
import { encodeHex } from "../utils/hex.ts"
import { decodeJson, isJsonObject, jsonText, type Json } from "../utils/json.ts"
import { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { FOLD_WORDS, shownLines, textLines } from "./text.ts"
import type { Context, ContextMessage, MessagePart, ToolDefinition } from "../model.ts"
import { computationStart, contextInvocation, line, predecessor, registers, type Line, type Registers } from "./registers.ts"
import { decodeContent, contentEdges, invocationAt, isInvocation, isOutputContent, requestId, wakesInput, type Content, type Event, type EventReader, type Invocation, answerOf, rejectionCause } from "./record.ts"
import { contextDescriptorAt, readContextDescriptor, routinesOf, toolDefinitionAt } from "./context-descriptor.ts"
import { callDefinition, encodeInvocation, encodeValue, invocationTargets, CALL_NAME, type ToolSet } from "./invocation.ts"
import { standingReturn, statesLastGeneration } from "./execution.ts"
import { reference, resolveReference, spokenReferences } from "./references.ts"
import { shortSpellings, shortened, SPOKEN_REFERENCE } from "../utils/reference-text.ts"
import { spokenGauge } from "./gauge.ts"
import { PresentationCoverage } from "./coverage.ts"
import { PROCESSOR_TOOL_NAMES, toolName } from "./tools.ts"
import { binaryMediaType, isModelMedia } from "../utils/media.ts"
import type { Window } from "./invocation.ts"
import { REASONING_WALL_CAUSE, invocationMetadata } from "../model.ts"
import { CONTINUATION_RESUMES, UNCHECKED, continuationAt, unmetConditions, type Continuation } from "./continuation.ts"
import { parseJson } from "../utils/parse-json.cjs"

/** Native media bytes one piece carries whole: an input's picture or clip, a result's file. A phone clip of a few
 * seconds runs 5-15 MB (desktop 2026-09-15: a 6.8 MB clip fell past a 5 MiB bound although the model takes video, and
 * the model went to ffmpeg for one frame). The gateway admits the album this bound composes; larger files remain
 * addressable through file tools, which cut frames or a clip. */
const MEDIA_BYTES = 20 * 1024 * 1024
/** The pictures one receipt shows by the references it names; more ride by their load road. */
const RESULT_PICTURES = 4
/** The newest exchange's album rides whole within this many bytes; a piece past the budget stands by reference. */
const MEDIA_ALBUM_BYTES = 48 * 1024 * 1024
/** The pictures scroll: media (image, video, audio) stands in the window newest first within this many bytes; the
 * newest exchange's album always rides whole, and an older one past the budget is named in its own message by a stub that states
 * the plain truth, it did not reach the model's eyes in this window, with its reference and size, so load puts it
 * back. The record keeps every picture; the window is a viewport. */
export const MEDIA_WINDOW_BYTES = 8 * 1024 * 1024
/** The reasoning a wall cut rides in its rejection: whole for the newest wall, so the generation that follows
 * continues from what the chain concluded and not from its last lines (gpt2-codegolf 2026-09-10: the discarded chain
 * had concluded the file's format rightly, the inlined tail was code, the next generation asserted the opposite and
 * kept it to the end; the named address was loaded in 1 of 8 walls); the last lines for an older wall, so the window
 * holds one chain at a time (circuit-fibsqrt 2026-09-09: seven walls in a row, the kept reasoning never loaded). */
const restsWhole = (memory: Memory, value: Address, lead: string): string => {
  const block = memory.get(value)
  if (block === undefined) return ""
  let text: string
  try { text = decodeUtf8(block.data()) } catch { return "" }
  return text.trim() === "" ? "" : ` ${lead}\n${text}`
}

/** A window quoted as data: every message under its role, an assistant's calls spelled with their arguments, a
 * picture by its type, size and address. What a frame inherits to summarize, never to continue. */
const quotedConversation = (messages: readonly ContextMessage[]): string => messages.map((message, index) => {
  const head = message.role === "assistant"
    ? `assistant${message.calls === undefined || message.calls.length === 0 ? "" : `, calling ${message.calls.map((call) => `${call.tool} ${JSON.stringify(call.args)}`).join("; ")}`}`
    : message.role === "tool" ? `tool result for call ${message.call}`
    : "source" in message ? ("call" in message ? `machine, the result of call ${message.call}` : "machine") : "user"
  const body = [...message.content.map((part) => part.kind === "text" ? part.text : `[${part.name === undefined ? part.mediaType : `${part.name}, ${part.mediaType}`}, ${part.data.length} bytes, at sha256:${part.address}]`), ...(message.role === "assistant" ? (message.calls ?? []).map(invocationMetadata).filter(value => value !== undefined) : [])].join("\n")
  return `--- message ${index + 1}, ${head}${message.address === undefined ? "" : `, source ${message.address}`}\n${body}`
}).join("\n\n")

/** Loading restores recognized media; decoding and capability selection remain outside Processor. */
/** The road to a piece of media that did not ride: load restores one within the bound for a model that takes its
 * kind; a clip for a model that takes none, or anything past the bound, goes through the workspace, where ffmpeg cuts
 * frames or a clip a picture model reads (desktop 2026-09-15: the old road said load shows a clip as hexadecimal,
 * and the model guessed an ffmpeg path and fed it an address). */
const mediaRoad = (mediaType: string, bytes: number): string => {
  const clip = mediaType.startsWith("video/") || mediaType.startsWith("audio/")
  const cut = clip ? "write_file (from) it to the workspace, cut frames or a clip with ffmpeg, then read_file the frames" : "write_file (from) it to the workspace and use file tools to process selected content"
  if (bytes > MEDIA_BYTES) return `it stands in the record at that address; the native media limit is ${MEDIA_BYTES} bytes; ${cut}`
  return clip ? `load it to restore its native content for a model that takes ${mediaType.split("/")[0]}; for one that does not, ${cut}` : "load it to restore its native content for a supporting model"
}

const shortValue = (spellings: ReadonlyMap<string, string>, value: Json): Json =>
  typeof value === "string" ? shortened(spellings, value)
  : Array.isArray(value) ? value.map((item) => shortValue(spellings, item))
  : isJsonObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shortValue(spellings, item)]))
  : value

/** the pictures scroll by recency: the newest pictures ride whole, these many, within the byte bound, newest first;
 * an older one stands by reference, one load away. A picture that rode in every later request cost the window its
 * size each time (video-processing 2026-09-08: 2 MB in 79 requests, 340 s); a picture that left after two turns
 * was loaded again and again while it was still the one the work was about (chess-best-move and extract-moves
 * 2026-09-09: 2 to 6 loads of the same board or frame per tape). The turn is the person's exchange, not the
 * generation: a picture rides through every generation of the exchange that received it and through the next
 * exchange, then stands by reference; a picture kept whole past that rode a 4.9 MB video through three small-talk
 * exchanges at 25k tokens and 9.5 s per reply (desktop 2026-09-15). */
const MEDIA_PICTURES = 2
/** How many of the person's exchanges a picture rides whole: the one that received it and the next. */
const MEDIA_EXCHANGES = 2
/** Everything the person attached in the newest exchange rides whole, an album the way a messenger sends one, up to
 * this many pieces; the pictures cap and the byte budget scroll older exchanges only (desktop 2026-09-15: two clips
 * sent together, the model answered about the first because the second fell past the budget). */
const MEDIA_ALBUM = 10
/** Only an inherited conversation's task preface is a preview; the invocation operand itself is complete. */
const TASK_BYTES = 8_192
const scrolled = (messages: readonly ContextMessage[], mediaBytes: number, textBytes: number): readonly ContextMessage[] => {
  let held = 0
  let pictures = 0
  // An exchange begins with the person's own message; receipts, deliveries and observations continue it.
  const exchange: number[] = []
  let exchanges = 0
  for (const message of messages) { if (message.role === "user" && !("source" in message) && message.wake !== false) exchanges += 1; exchange.push(exchanges) }
  const out: ContextMessage[] = []
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at]!
    let changed = false
    const content = message.content.map((part): MessagePart => {
      if (part.kind !== "data") return part
      if (!isModelMedia(part.mediaType)) {
        if ((part.mediaType.startsWith("text/") || part.mediaType === "application/json") && part.data.length <= textBytes) return part
        changed = true
        if (part.mediaType.startsWith("text/") || part.mediaType === "application/json") return {
          kind: "text" as const,
          text: `[${part.mediaType}, ${part.data.length} bytes at sha256:${part.address}; showing first ${textBytes} bytes. Load the address to read further.]\n${decodeUtf8(part.data.subarray(0, textBytes), false)}`,
        }
        return { kind: "text", text: `[File: ${part.name === undefined ? "" : `${part.name}, `}${part.mediaType}, ${part.data.length} bytes, at sha256:${part.address}. These are stored file bytes, not extracted document text. Write this address to a workspace file with write_file (from), then read_file it: a PDF reads as its text, page by page. A raw load inspects bytes; it does not extract document contents.]` }
      }
      const age = exchanges - exchange[at]!
      const recent = age < MEDIA_EXCHANGES
      if (recent) { held += part.data.length; pictures += 1 }
      const rides = age === 0 ? pictures <= MEDIA_ALBUM && held <= MEDIA_ALBUM_BYTES : pictures <= MEDIA_PICTURES && (pictures === 1 || held <= mediaBytes)
      if (recent && part.data.length <= MEDIA_BYTES && rides) return part
      changed = true
      return { kind: "text", text: `[${part.mediaType.split("/")[0]} did not ride this window: ${part.name === undefined ? "" : `${part.name}, `}${part.mediaType}, ${part.data.length} bytes, at sha256:${part.address}; ${mediaRoad(part.mediaType, part.data.length)}]` }
    })
    out.unshift(changed ? Object.freeze({ ...message, content: Object.freeze(content) }) : message)
  }
  return out
}

/** Sampling is distinct from other machine-authored history, such as launches. */
export const isObservation = (message: ContextMessage): message is Extract<ContextMessage, { role: "user"; source: "machine" }> & Readonly<{ call?: undefined }> =>
  message.role === "user" && "source" in message && "observation" in message && message.observation === true


/** The line is the unit: text is shown by lines within resultBytes, from the window's start (line 1 by default) to
 * its end or as far as the bound allows, and the notice states the range shown and the next; a value that is not
 * text is shown by its first bytes as hexadecimal with the road to the rest. Every edge is spelled, because a
 * listed edge is the model's only authority over it. */
const blockText = (block: Block, resultBytes: number, window?: Window): string => {
  const bytes = block.data()
  const address = reference(block.address)
  let text: string | undefined
  try { text = decodeUtf8(bytes) } catch { text = undefined }
  let data: string
  let position = ""
  let whole = false
  if (window?.kind === "bytes" || text === undefined) {
    const start = window?.kind === "bytes" ? Math.min(window.start, bytes.length) : 0
    let end = Math.min(bytes.length, window?.kind === "bytes" ? window.end ?? bytes.length : bytes.length, start + resultBytes)
    let encoding = "UTF-8"
    try { data = decodeUtf8(bytes.subarray(start, end)) } catch {
      encoding = "hexadecimal"
      end = Math.min(end, start + Math.max(1, Math.floor(resultBytes / 2)))
      data = encodeHex(bytes.subarray(start, end))
    }
    whole = start === 0 && end === bytes.length
    position = `value ${address} · ${bytes.length} bytes · showing bytes ${start}:${end} (0-based, end-exclusive), ${encoding}${end < bytes.length ? `; continue with load {"from":"${address}","start_byte":${end},"end_byte":${Math.min(bytes.length, end + resultBytes)}}` : " (end)"}`
  } else {
    const lines = textLines(text)
    const span = shownLines(lines, resultBytes, window)
    const first = span.first
    let shown = lines.slice(first - 1, span.last)
    let cut = ""
    if (shown.length === 1 && Buffer.byteLength(shown[0]!) > resultBytes) {
      // Line paging cannot reach the tail of a single long line. Its byte continuation needs no host capability.
      const head = Buffer.from(shown[0]!).subarray(0, resultBytes).toString("utf8").replace(/\uFFFD+$/, "")
      const nextByte = Buffer.byteLength(lines.slice(0, first - 1).map(line => `${line}\n`).join("")) + Buffer.byteLength(head)
      cut = ` · line ${first} is ${Buffer.byteLength(shown[0]!)} bytes and is shown to its ${Buffer.byteLength(head)}th byte; continue with load {"from":"${address}","start_byte":${nextByte},"end_byte":${Math.min(bytes.length, nextByte + resultBytes)}}`
      shown = [head]
    }
    // Lines are numbered as cat -n numbers them, so a line seen is a line the model can name in an edit or a range.
    const width = String(lines.length).length
    data = shown.length > 1 || lines.length > 1 ? shown.map((line, at) => `${String(first + at).padStart(width)}\t${line}`).join("\n") : shown.join("\n")
    const last = first - 1 + shown.length
    const pageSpan = window?.end === undefined ? shown.length : Math.max(1, window.end - (window.start ?? 1) + 1)
    whole = first === 1 && last >= lines.length && cut === ""
    position = whole ? "" : cut !== "" ? `value ${address} · ${lines.length} lines · showing lines ${first}:${last}${cut}` : last < lines.length
      ? `value ${address} · ${lines.length} lines · showing lines ${first}:${last}${cut}; continue with ${(window?.continuation ?? ((next, count) => `load {"from":"${address}","start_line":${next},"end_line":${next + count - 1}}`))(last + 1, pageSpan)}`
      : `value ${address} · ${lines.length} lines · showing lines ${first}:${last}${cut} (end)`
  }
  const edges = block.edges.length === 0 ? "" : `edges {${block.edges.map((edge, index) => `${index}: ${reference(edge)}`).join(", ")}}`
  const notice = position === "" ? "" : whole ? position : `Partial view of this Block. Content outside the shown range has not been read in this response; absence from this excerpt is not absence from the Block. ${position}`
  return [notice, data, edges].filter((part) => part !== "").join("\n")
}

const contentParts = (memory: Memory, content: Content): readonly MessagePart[] => content.map((part) => {
  if (part.kind === "text") return part
  const block = memory.get(part.address)
  if (block === undefined) throw new Error(`content data does not stand: ${part.address}`)
  return { kind: "data", address: part.address.toString(), data: block.data(), mediaType: part.mediaType, ...(part.name === undefined ? {} : { name: part.name }) }
})

const flat = (text: string, bound: number): string => {
  const words = text.replace(/\s+/g, " ").trim()
  return words.length <= bound ? words : `${words.slice(0, bound - 1)}…`
}

/** The value a condition tested: a check's receipt read as the Processor reads it, JSON data or JSON words. */
const testedValue = (memory: Memory, value: Address): Json | undefined => {
  const block = memory.get(value)
  if (block === undefined) return undefined
  try {
    const content = decodeContent(block)
    const part = content.length === 1 ? content[0] : undefined
    if (part?.kind === "data" && part.mediaType === "application/json") return decodeJson(memory.get(part.address)!.data())
    return parseJson(content.map(item => item.kind === "text" ? item.text : "").join(""), { repair: false }) as Json
  } catch { return jsonValue(block) }
}

/** What a declared continuation that sent a stop back to work tells the model: which conditions the stop missed, each
 * with its question's own words and value, and the facts the machine gave the check (open failures, the inputs after
 * the request, what the stop's links delivered), so the model fixes a named ground or says what could not be done.
 * A bare verdict gave it nothing to act on (Stan staging trace 2026-09-23: after "Branch decisions: matched false"
 * a task sent its unchanged report six times with `send` and called a `return` tool that does not exist). */
const refusalWords = (memory: Memory, read: EventReader, on_stop: Continuation, path: readonly string[], at: Address, requests: ReadonlyMap<string, Address>, receipts: ReadonlyMap<string, Address>, refusals: number): string | undefined => {
  const unmet: string[] = [], facts: string[] = []
  path.forEach((selected, index) => {
    const node = continuationAt(on_stop, path.slice(0, index))
    if (selected !== "else" || !("if" in node)) return
    const request = requests.get(`${at}\n${JSON.stringify([...path.slice(0, index), "if"])}`)
    const receipt = request === undefined ? undefined : receipts.get(requestId(request, 0))
    const tested = receipt === undefined ? undefined : testedValue(memory, receipt)
    let invoked: Invocation | undefined
    try { invoked = request === undefined ? undefined : invocationAt(memory, request, 0, read) } catch { invoked = undefined }
    const questions = invoked === undefined ? undefined : contextDescriptorAt(memory, invoked.tool)?.questions
    for (const name of tested === undefined ? ["condition"] : unmetConditions(tested, node.matches)) {
      const answer = isJsonObject(tested) ? tested[name] : undefined
      const number = isJsonObject(answer) ? ["noul", "score", "confidence"].map(key => answer[key]).find((held): held is number => typeof held === "number") : undefined
      const value = number === undefined ? (answer === undefined ? "" : ` (${flat(jsonText(answer), 80)})`) : ` (${number.toFixed(2)})`
      unmet.push(`- ${name}${value}${questions?.[name] === undefined ? "" : `: ${questions[name]!.instructions}`}`)
    }
    const args = invoked === undefined ? undefined : jsonValue(memory.get(invoked.argument)!)
    const items = (key: string): readonly Readonly<Record<string, Json>>[] => {
      const held = isJsonObject(args) ? args[key] : undefined
      return isJsonObject(held) && Array.isArray(held["items"]) ? held["items"].filter(isJsonObject) : []
    }
    const said = (value: Json | undefined, bound: number): string => typeof value === "string" ? flat(value, bound) : ""
    for (const call of items("calls")) {
      if (call["tool"] === "publish") facts.push(`- your answer's link delivered the ${said(call["made"], 20)} "${said(call["subject"], 80)}"`)
      else if (call["tool"] === "cite") facts.push(`- your answer links ${said(call["subject"], 200)}, which no read of this task opened: open it before citing what it says, or say it was seen only in search results`)
      else if (call["outcome"] === "pending" || (call["outcome"] === "failed" && call["superseded"] !== true)) facts.push(`- open: ${said(call["tool"], 40)} "${said(call["subject"], 80)}": ${call["outcome"] === "pending" ? "no receipt yet" : said(call["error"], 160) || "failed"}`)
    }
    for (const input of items("inputs").slice(0, 3)) facts.push(`- said after the request: "${said(input["text"], 200)}"`)
  })
  if (unmet.length === 0) return undefined
  const last = refusals >= CONTINUATION_RESUMES
  return [
    `Your proposed answer was NOT delivered: the check declared for this invocation did not confirm it (refusal ${refusals} of at most ${CONTINUATION_RESUMES}). The next answer is checked again${last ? " and delivered whatever the check says, with the points still unmet named as unconfirmed" : `; after ${CONTINUATION_RESUMES} refusals the next answer is delivered with the points still unmet named as unconfirmed`}.`,
    "Unmet:", ...unmet,
    ...(facts.length === 0 ? [] : ["Facts the check read:", ...[...new Set(facts)].slice(0, 12)]),
    "Resolve each unmet point with the work it needs, or say plainly in the answer what could not be done and what was tried. Then end the turn with the answer itself: ending the turn is its delivery. Never send the answer or a copy of it with send, and do not repeat it unchanged.",
  ].join("\n")
}

const continuationProjection = (memory: Memory, event: Extract<Event, { kind: "output" | "return" }>) => {
  if (event.continuation === undefined) return {}
  const block = memory.get(event.continuation.address)
  if (block === undefined) throw new Error(`continuation does not stand: ${event.continuation.address}`)
  return { continuation: { address: block.address.toString(), data: block.data(), mediaType: event.continuation.mediaType } }
}

const jsonValue = (block: Block): Json | undefined => {
  try { return decodeJson(block.data()) } catch { return undefined }
}

// Inline only notation that reconstructs the exact operand, including its edges.
const inlineValue = (block: Block): Json | undefined => {
  const value = jsonValue(block)
  if (value === undefined) return undefined
  try {
    const encoded = encodeValue(value)
    const address = encoded instanceof Address ? encoded : encoded.address
    return address.equals(block.address) ? value : undefined
  } catch { return undefined }
}

const describeValue = (block: Block, resultBytes: number, window?: Window): Readonly<Record<string, Json>> => {
  const whole = window === undefined || (window.kind === "lines" && window.start === 1 && window.end === undefined)
  const value = whole && block.data().length <= resultBytes ? inlineValue(block) : undefined
  return { address: reference(block.address), ...(window?.name === undefined ? {} : { path: window.name }), ...(value === undefined ? { content: blockText(block, resultBytes, window) } : { value }) }
}

/** Reading a descriptor presents its instructions and direct callable interface.
 * Only the displayed interface contributes bindings; bytes/ranges remain raw reads. */
const descriptorView = (memory: Memory, address: Address, tools: ToolSet, resultBytes: number) => {
  const descriptor = contextDescriptorAt(memory, address)
  if (descriptor === undefined) return undefined
  const exports = descriptor.tools.flatMap(address => {
    const definition = tools.addressed(address)?.definition ?? contextDescriptorAt(memory, address)
    return definition === undefined ? [] : [{ address, definition }]
  })
  const unavailable = descriptor.tools.filter(address => !exports.some(binding => binding.address.equals(address))).map(address => reference(address))
  // Schemas already stand in Context.tools. Repeating them here used up the
  // read budget before the model could see the descriptor's instructions.
  const definitions = exports.map(({ address, definition }) => ({ address: reference(address), name: definition.name }))
  const interfaceBytes = encodeUtf8(JSON.stringify(definitions)).length
  const shown = interfaceBytes <= resultBytes
  const instructions = describeValue(memory.get(descriptor.system)!, Math.max(1, resultBytes - (shown ? interfaceBytes : 0)))
  const printed = JSON.stringify(instructions)
  const systemEdges = memory.get(descriptor.system)!.edges.filter(edge => printed.includes(reference(edge)))
  return {
    exports: shown ? exports.map(binding => binding.address) : [],
    addresses: [descriptor.system, ...systemEdges],
    value: {
      address: reference(address), name: descriptor.name, description: descriptor.description,
      parameters: descriptor.parameters, instructions,
      notice: `To restore this interface later, load ${reference(address)}. The instructions address alone contains text, not these tool bindings.`,
      ...(unavailable.length === 0 ? {} : { unavailableTools: unavailable, notice: "These referenced tools are not connected to this runtime. Reloading this descriptor cannot connect them; the host must supply the matching interfaces." }),
      ...(shown ? { tools: definitions } : { toolsShown: false, notice: "The direct interface exceeds the result byte budget. Load individual tool references to inspect them; no additional named tools are offered by this read." }),
    },
  }
}

const routineDefinition = (definition: ToolDefinition & { wait?: true }): ToolDefinition => ({
  name: definition.name, parameters: definition.parameters,
  description: `${definition.description}\n${definition.wait ? "The caller waits for this report; new input can interrupt the wait." : "Starts a child; its result arrives automatically. Continue independent work or end the turn to wait."}`,
})

/** The echo is not shown twice: a result whose bytes are exactly a text the invocation's own argument supplied
 * (write_file text, stdin text) already stands in the window as the model's words; the receipt names the Block
 * and its size instead of repeating the text. */
const echoedArgument = (block: Block, args: Json | undefined): boolean => {
  if (!isJsonObject(args)) return false
  const data = block.data()
  return Object.values(args).some((value) => typeof value === "string" && value.length > 0 && equalBytes(encodeUtf8(value), data))
}

export type Compiled = Readonly<{
  target: Address
  context: Context
  contexts: readonly Readonly<{ address: Address; definition: ToolDefinition }>[]
  /** The return cycle: the observation riding the tail states that this is the frame's last admitted generation. */
  lastGeneration: boolean
  effects?: "memory" | "none"
  /** The frame's task as the system text pins it: the argument spelled, whole or its head; absent for an empty argument. */
  task?: string
}>

type CallProjection = Readonly<{ call: Readonly<{ tool: string; args: Json }>; addresses: readonly Address[] }>

/** the fold keeps the name: a call whose argument is too long for the window keeps its tool's name and its
 * argument's shape, each long string folded to its head with the whole argument's address, so the model reads its
 * own write_file as a write_file and not as an anonymous call (circuit-fibsqrt 2026-09-08: "I had a bad tool call",
 * one rewrite). */
const FOLD_CHARS = 512
const foldedValue = (block: Block): Json | undefined => {
  const value = jsonValue(block)
  if (!isJsonObject(value)) return undefined
  return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, typeof held === "string" && held.length > FOLD_CHARS
    ? `${held.slice(0, FOLD_CHARS / 2)}\u2026 [${held.length - FOLD_CHARS / 2} ${FOLD_WORDS} ${reference(block.address)}]`
    : held]))
}

const toolCall = (memory: Memory, block: Block, invocation: Invocation, contexts: Compiled["contexts"], tools: ToolSet, resultBytes: number): CallProjection => {
  const connected = tools.addressed(invocation.tool)
  const bound = connected?.definition ?? contexts.find((binding) => binding.address.equals(invocation.tool))?.definition
  // A call keeps its name after its handler is gone: the definition the record holds spells it, and the tool's
  // address stays visible, since no binding of this window names it.
  const recorded = bound === undefined ? toolDefinitionAt(memory, invocation.tool) : undefined
  const definition = bound ?? recorded
  const whole = block.data().length <= resultBytes
  const argument = whole ? inlineValue(block) : foldedValue(block)
  if (definition !== undefined && isJsonObject(argument)) {
    return { call: { tool: definition.name, args: argument }, addresses: whole ? (recorded === undefined ? block.edges : [invocation.tool, ...block.edges]) : [invocation.tool, invocation.argument, ...block.edges] }
  }
  if (argument !== undefined) {
    return { call: { tool: CALL_NAME, args: { tool: reference(invocation.tool), argument } }, addresses: [invocation.tool, ...block.edges] }
  }
  return { call: encodeInvocation(invocation), addresses: [invocation.tool, invocation.argument] }
}

const contextFrame = (memory: Memory, head: Address, read: EventReader) => {
  const entry = line(memory, head, read, "computation")[0]
  const frame = entry?.event
  if (frame?.kind !== "frame") throw new Error("selected context has no frame")
  invocationAt(memory, frame.request, frame.slot, read)
  return { ...frame, address: entry!.address }
}

/** A result's words and size as the window would show them: a content's text parts and its text or JSON data parts
 * read from their blocks, a value's own spelling, else the bytes as text; the size counts the data the content names,
 * since a load's result is a content whose words stand in the block it names. Bounded by `limit` characters. */
export const resultText = (memory: Pick<Memory, "get">, value: Address, limit: number): Readonly<{ text: string; bytes: number }> => {
  const block = memory.get(value)
  if (block === undefined) return { text: "", bytes: 0 }
  let bytes = block.data().length
  const pieces: string[] = []
  try {
    for (const part of decodeContent(block)) {
      if (part.kind === "text") { pieces.push(part.text); continue }
      const held = memory.get(part.address)
      bytes += held?.data().length ?? 0
      if (held !== undefined && (part.mediaType === "text/plain" || part.mediaType === "application/json")) {
        try { pieces.push(decodeUtf8(held.data())); continue } catch { /* not text after all */ }
      }
      pieces.push(`[${part.name === undefined ? part.mediaType : `${part.name}, ${part.mediaType}`}, ${held?.data().length ?? 0} bytes]`)
    }
    return { text: pieces.join("\n").slice(0, limit), bytes }
  } catch { /* a value, not content */ }
  const held = jsonValue(block)
  const text = typeof held === "string" ? held : held === undefined ? (() => { try { return decodeUtf8(block.data()) } catch { return "" } })() : jsonText(held)
  return { text: text.slice(0, limit), bytes }
}

/** A folded result: its first `head` characters and the plain truth that the rest did not reach the model's eyes in
 * this window, with its address and size, so load puts it back. The record keeps the whole; the window is a viewport,
 * as it is for the pictures that scrolled. */
const foldedProjection = (memory: Memory, result: Extract<Event, { kind: "result" }>, head: number): Readonly<{ content: readonly MessagePart[]; addresses: readonly Address[] }> => {
  const { text, bytes } = resultText(memory, result.value, Math.max(head, 1))
  const shown = head > 0 ? text.slice(0, head) : ""
  const notice = shown === "" ? `[Result folded: ${bytes} bytes stand at ${reference(result.value)}; load reads them.]`
    : `[Result folded to its first ${shown.length} characters; the whole, ${bytes} bytes, stands at ${reference(result.value)}; load reads it.]`
  return { content: [{ kind: "text", text: shown === "" ? notice : `${notice}\n${shown}` }], addresses: [result.value] }
}

const resultProjection = (memory: Memory, result: Extract<Event, { kind: "result" }>, terminal: Address | undefined, caller: string, resultBytes: number, read: EventReader, window?: Window, args?: Json, repeated?: string, loaded?: ReturnType<typeof descriptorView>): Readonly<{ content: readonly MessagePart[]; addresses: readonly Address[] }> => {
  const block = memory.get(result.value)
  if (block === undefined) throw new Error(`tool result does not stand: ${result.value}`)
  let returnedContent: readonly MessagePart[] | undefined
  if (terminal !== undefined) {
    const frame = contextFrame(memory, terminal, read)
    if (!frame.request.equals(result.request) || frame.slot !== result.slot) throw new Error("context result does not match its frame")
    const returned = standingReturn(memory, terminal, read)
    if (returned !== undefined && returned.value.equals(result.value)) returnedContent = contentParts(memory, decodeContent(block))
  }
  // The value's own address is the one its evidence names; a frame read_file returned is cited by it (desktop
  // 2026-09-15: three answers naming the frames were refused, each a regeneration, because only the edges were visible).
  const addresses = [block.address, ...block.edges, ...(loaded?.addresses ?? [])]
  // A completed child may hand off an artifact. An explicit read/write already
  // selects its value and must not also unfold that value's neighbors.
  let remaining = returnedContent === undefined ? 0 : Math.min(resultBytes, 4096)
  // A picture a receipt names is shown as the picture, a few a receipt: a screenshot's receipt named its file and every
  // one of 30 screenshots was followed by a read of it (phone 2026-09-20..23). The window's recency law scrolls them.
  const pictures: MessagePart[] = []
  const references = block.edges.map(address => {
    const media = returnedContent?.find(part => part.kind === "data" && part.address === address.toString())
    if (media?.kind === "data") return { address: reference(address), contentShown: true, mediaType: media.mediaType }
    const linked = memory.get(address)
    if (linked === undefined) throw new Error(`result reference does not stand: ${address}`)
    const size = linked.data().length
    const picture = pictures.length < RESULT_PICTURES && size <= MEDIA_BYTES && window?.kind !== "bytes" ? binaryMediaType(linked.data()) : undefined
    if (picture !== undefined && picture.startsWith("image/") && isModelMedia(picture)) {
      pictures.push({ kind: "data", address: address.toString(), data: linked.data(), mediaType: picture })
      return { address: reference(address), contentShown: true, mediaType: picture, bytes: size }
    }
    // The size is the one fact that decides whether to load; every unshown entry carries it with the load road.
    const unloaded = { address: reference(address), bytes: size, contentShown: false, load: { from: reference(address) } }
    if (remaining === 0 || size > remaining) return unloaded
    // Binary data retains its explicit read path; previews never invent a modality.
    try {
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(decodeUtf8(linked.data()))) return unloaded
    } catch { return unloaded }
    remaining -= size
    const description = describeValue(linked, resultBytes)
    const edges = linked.edges.map(reference)
    addresses.push(...linked.edges)
    return { ...description, bytes: size, contentShown: true, ...(edges.length === 0 ? {} : { references: edges }) }
  })
  // Recognized file bytes from load and connected reads share native presentation.
  // Explicit byte inspection remains raw; only the adapter selects model capabilities.
  const media = terminal === undefined && window?.kind !== "bytes" ? binaryMediaType(block.data()) : undefined
  const echoed = terminal === undefined && media === undefined && window === undefined && echoedArgument(block, args)
  const description = loaded?.value ?? (media !== undefined ? { address: reference(block.address), mediaType: media, bytes: block.data().length, ...(block.data().length > MEDIA_BYTES ? { shown: false } : {}) }
    : echoed ? { address: reference(block.address), bytes: block.data().length, content: "the exact text supplied in this call" }
    : returnedContent === undefined ? describeValue(block, resultBytes, window) : {
    address: reference(block.address),
    content: returnedContent.every(part => part.kind === "text") ? returnedContent.map(part => part.text).join("\n")
      : returnedContent.map(part => part.kind === "text" ? { text: part.text } : { address: `sha256:${part.address}`, mediaType: part.mediaType }),
  })
  const evidence = {
    invocation: requestId(result.request, result.slot),
    request: reference(result.request),
    caller,
    ...(terminal === undefined ? {} : { source: "machine", status: returnedContent === undefined ? "failed" : "completed" }),
    result: description,
    ...(references.length === 0 ? {} : { references }),
    // A picture read again is the road the window offers when it scrolled, not a repeat to name (video-processing
    // 2026-09-10: 61 receipts in one window named a repeat and said the picture did not ride).
    ...(repeated === undefined || media !== undefined ? {} : { repeated }),
  }
  return {
    // Presentation order is deliberate: the answer precedes its linked evidence.
    // This transient message is not the canonical encoding used to identify Blocks.
    content: [
      { kind: "text", text: JSON.stringify(evidence) },
      ...(media !== undefined && block.data().length <= MEDIA_BYTES ? [{ kind: "data" as const, address: block.address.toString(), data: block.data(), mediaType: media }] : []),
      ...(returnedContent?.filter(part => part.kind === "data") ?? []),
      ...pictures,
    ],
    addresses,
  }
}

const valueProjection = (block: Block, resultBytes: number): Readonly<{ content: readonly MessagePart[]; addresses: readonly Address[] }> => {
  const data = block.data()
  if (data.length <= resultBytes && inlineValue(block) !== undefined) {
    return {
      content: [{ kind: "data", address: block.address.toString(), data, mediaType: "application/json" }],
      addresses: block.edges,
    }
  }
  return { content: [{ kind: "text", text: blockText(block, resultBytes) }], addresses: block.edges }
}

export const compile = (memory: Memory, history: Line, state: Registers, tools: ToolSet, resultBytes: number, read: EventReader, mediaBytes: number, withheld?: (program: Address) => string | undefined): Compiled => {
  const invoked = contextInvocation(memory, state, read)
  const descriptor = readContextDescriptor(memory, invoked.target)
  const restrictions = [descriptor.effects, ...history.map(({ event }) => {
    const target = event.kind === "frame" ? invocationAt(memory, event.request, event.slot, read).tool : event.kind === "origin" ? event.target : undefined
    return target === undefined ? undefined : readContextDescriptor(memory, target).effects
  })]
  const effects = restrictions.includes("none") ? "none" : restrictions.includes("memory") ? "memory" : undefined
  const systemAddress = descriptor.system
  const text = memory.get(systemAddress)
  if (text === undefined) throw new Error(`system does not stand: ${systemAddress}`)
  const system = decodeUtf8(text.data())
  const names = new Set<string>()
  // A program whose organ this machine lacks is not on the surface: it is not offered, as a computer's tools are not
  // offered without the computer; the record still holds it, and a machine with the organ offers it again.
  const contexts = routinesOf(memory, descriptor).filter((address) => withheld?.(address) === undefined).map((address) => {
    const descriptor = readContextDescriptor(memory, address)
    const definition = routineDefinition(descriptor)
    const name = definition.name
    if (name === CALL_NAME || tools.named(name) !== undefined) throw new Error(`context descriptor name collides with tool: ${name}`)
    if (names.has(name)) throw new Error(`duplicate tool name: ${name}`)
    names.add(name)
    return Object.freeze({ address, definition })
  }).sort((left, right) => left.definition.name < right.definition.name ? -1 : left.definition.name > right.definition.name ? 1 : 0)
  const base = history.findIndex(({ address }) => address.equals(computationStart(state)))
  if (base < 0) throw new Error("base is not on the selected line")
  const addresses = new Set<string>(text.edges.filter((edge) => system.includes(reference(edge))).map(String))
  addresses.add(systemAddress.toString())
  addresses.add(invoked.argument.toString())
  const argument = memory.get(invoked.argument)
  if (argument === undefined) throw new Error(`argument does not stand: ${invoked.argument}`)
  const argumentJson = jsonValue(argument)
  const argumentAddress = reference(invoked.argument)
  const renderedArgument = argumentJson === undefined ? blockText(argument, resultBytes) : jsonText(argumentJson)
  for (const edge of argument.edges) if (renderedArgument.includes(reference(edge))) addresses.add(edge.toString())
  // The invocation operand stays visible when the model window moves.
  // the opening message names only its address (regex-chess 2026-09-08: seventy generations after compaction with
  // neither the task nor its acceptance in sight). An empty argument is named too; its work is in the messages.
  const emptyArgument = isJsonObject(argumentJson) && Object.keys(argumentJson).length === 0
  const spelledArgument = typeof argumentJson === "string" ? argumentJson : renderedArgument
  let newestWall: Readonly<{ index: number; older: ContextMessage }> | undefined
  const argumentMessage: ContextMessage = effects === "none" ? {
    role: "user", address: argumentAddress,
    content: [{ kind: "text", text: spelledArgument }],
  } : {
    role: "user",
    content: [{ kind: "text", text: `Execute this invocation using your instructions.${emptyArgument ? " The argument is empty: the work is stated in the messages that follow." : ` The argument stands in your system text; its address is ${argumentAddress}.`}` }],
  }
  const messages: ContextMessage[] = [argumentMessage]
  if (state.frame !== undefined) {
    let remaining = Math.min(resultBytes, 4096)
    const label = "Selected argument evidence (data):\n"
    const clipped = "\n[Preview clipped; load this address for more.]"
    const selected = argument.edges
    let pictures = 0
    for (const edge of selected) {
      if (!addresses.has(edge.toString())) continue
      const block = memory.get(edge)!
      // A picture the argument names is shown as the picture, as a receipt's is: a frame asked about one would
      // otherwise spend its first generation loading it.
      const picture = pictures < RESULT_PICTURES && block.data().length <= MEDIA_BYTES ? binaryMediaType(block.data()) : undefined
      if (picture !== undefined && picture.startsWith("image/") && isModelMedia(picture)) {
        pictures += 1
        messages.push({ role: "user", source: "machine", address: reference(edge), content: [{ kind: "text", text: "Selected argument evidence (picture):" }, { kind: "data", address: edge.toString(), data: block.data(), mediaType: picture }] })
        continue
      }
      const allowance = remaining - Buffer.byteLength(label + clipped)
      if (allowance <= 0) continue
      let content = blockText(block, allowance)
      if (Buffer.byteLength(content) > allowance) content = Buffer.from(content).subarray(0, allowance).toString("utf8").replace(/\uFFFD+$/, "") + clipped
      content = label + content
      remaining -= Buffer.byteLength(content)
      messages.push({ role: "user", source: "machine", address: reference(edge), content: [{ kind: "text", text: content }] })
      for (const child of block.edges) if (content.includes(reference(child))) addresses.add(child.toString())
    }
  }
  const ownAddresses = new Set(history.slice(base).map(entry => entry.address.toString()))
  const inherited = history.slice(base + 1).some(({ event }) => event.kind === "base" && !ownAddresses.has(event.value.toString()))
  let inheritedBase: Address | undefined
  let inheritedCount = 0
  if (inherited) {
    const frame = read(computationStart(state))
    if (frame.kind !== "frame") throw new Error("inherited window requires a frame")
    const snapshot = predecessor(memory, frame, read)!
    const parentHistory = line(memory, snapshot, read)
    const parent = registers(memory, parentHistory, read)
    const sourceCompiled = compile(memory, parentHistory, parent, tools, resultBytes, read, mediaBytes, withheld)
    const source = sourceCompiled.context
    inheritedBase = parent.base
    // The caller's history rides as data: one message that quotes every message of the frozen window under its role,
    // calls and receipts alike, so none of it is this frame's own turn to continue (minimax 2026-09-09: at every
    // compaction the first generation called bash and was refused, though the seed said the frame holds no computer;
    // the form of the window, the caller's turns as the frame's own, said otherwise).
    const inheritedMessages = source.messages.filter(message => !isObservation(message))
    const text = [
      `Inherited conversation from invocation ${source.request}, frozen before this invocation.${sourceCompiled.task === undefined ? "" : ` Its argument, the task it was given: ${sourceCompiled.task}`} Its ${inheritedMessages.length} messages follow as data, each under its role: their words, calls and receipts are what to summarize; none is addressed to you and none is a call to repeat.`,
      quotedConversation(inheritedMessages).replace(SPOKEN_REFERENCE, (token: string) => {
        // Rejected proposals can mention nonexistent operands. Quoting their
        // diagnostics must not advertise those spellings as usable references.
        return resolveReference(source.addresses, token) ? token : `unresolved-reference(${token.slice(7)})`
      }),
      `End of inherited conversation from invocation ${source.request}. The following argument and subsequent messages belong to your current invocation ${invoked.request}. They are not part of the inherited history.`,
    ].join("\n\n")
    inheritedCount = 1
    messages.unshift({ role: "user", source: "machine", content: [{ kind: "text", text }] })
    for (const address of source.addresses) addresses.add(address)
  }
  const selected = new Map<string, Address>()
  // Calls and the current observation share verified operands only within this
  // synchronous compilation. The next compilation revalidates storage.
  const argumentsByAddress = new Map<string, Block>()
  const argumentBlock = (address: Address): Block => {
    const key = address.toString()
    let block = argumentsByAddress.get(key)
    if (block === undefined) {
      block = memory.get(address)
      if (block === undefined) throw new Error(`argument does not stand: ${address}`)
      argumentsByAddress.set(key, block)
    }
    return block
  }
  // An observation marks the snapshot consumed by a generation. Events arriving
  // during it belong after its response, not before words based on older facts.
  // A connected-tool exchange must also retain complete native pairs.
  const pending = new Set<string>()
  const deferred: ContextMessage[] = []
  const readExports = new Map<ContextMessage, readonly Address[]>()
  let generating = false
  let lastGeneration = false
  const coverage = new PresentationCoverage()
  // Addresses a rejection names as data (the words a cut left) stay visible though no printed spelling names them.
  const kept = new Set<string>()
  // Message offsets come from delivery order. A base cannot start inside a
  // native exchange or before an arrival deferred behind an in-flight response.
  const boundaries = new Map<string, number>([[computationStart(state).toString(), inheritedCount]])
  if (inheritedBase !== undefined) boundaries.set(inheritedBase.toString(), 0)
  // The loop guard: a result whose tool, argument and value all stand at the same addresses as the result before it
  // is named as such in its receipt, with the count of the run, so a model asking the computer the same question and
  // getting the same answer reads the fact instead of inferring progress from the asking. The run is counted from
  // the window's base, as the guard's teeth count it (processor.ts repeats), so the receipts it names are in view.
  // The guard's memory: per call, the value it last answered with and how many times alike; the answer is read only
  // when the same call stands again, so a line of distinct calls costs no extra reads.
  const answers = new Map<string, { value: Address; answer?: string; times: number }>()
  const flush = (): void => {
    if (!generating && pending.size === 0) messages.push(...deferred.splice(0))
  }
  const deliver = (message: ContextMessage): void => {
    if ((generating || pending.size > 0) && message.role === "user") deferred.push(message)
    else messages.push(message)
  }
  const receipt = (message: Extract<ContextMessage, { role: "tool" }>): void => {
    messages.push(message)
    pending.delete(message.call)
    flush()
  }
  // The folds since the base: a folded result stands as its head and its address, the record keeping every byte.
  const folds = new Map<string, number>()
  let previousControl: Extract<Event, { kind: "control" }> | undefined
  // A declared continuation's checks: the request each condition called, by stop and path, and the receipts, so a
  // refusal names what the check found; refusals are counted since the input that last woke the invocation.
  const checkRequests = new Map<string, Address>(), checkReceipts = new Map<string, Address>()
  let refusals = 0
  for (const { event } of history.slice(base + 1)) if (event.kind === "fold") for (const entry of event.entries) folds.set(requestId(entry.request, entry.slot), entry.head)
  for (let at = base + 1; at < history.length; at += 1) {
    const { address, event } = history[at] as Line[number]
    if (wakesInput(event)) refusals = 0
    if (event.kind === "control" && event.request !== undefined && event.path !== null) checkRequests.set(`${event.at}\n${JSON.stringify(event.path)}`, event.request)
    if (event.kind === "result") checkReceipts.set(requestId(event.request, event.slot), event.value)
    if (address.equals(state.base)) answers.clear()
    if (pending.size === 0 && ((!generating && deferred.length === 0) || event.kind === "output" || event.kind === "return" || event.kind === "rejection")) boundaries.set(address.toString(), messages.length)
    if (event.kind === "base") {
      if (!boundaries.has(event.value.toString())) throw new Error("base must begin at a complete message exchange")
      // Opaque state belongs to the old window; visible native calls keep their
      // identities. Later generations may establish new provider continuation.
      for (let i = 0; i < messages.length; i += 1) {
        const message = messages[i]!
        if (message.role === "assistant" && message.continuation !== undefined) {
          const { continuation: _, ...visible } = message
          messages[i] = visible
        }
      }
    }
    if (event.kind === "observation") {
      // A new admission consumes arrivals left by a cancelled generation too.
      generating = false
      flush()
      generating = true
    }
    if (event.kind === "observation" && address.equals(state.head)) {
      const block = memory.get(event.value)
      if (block === undefined) throw new Error(`observation value does not stand: ${event.value}`)
      // The return cycle: an observation naming this generation the frame's last compiles a window whose tools stay
      // declared with no call accepted, so the cached prefix stands and the frame ends with words rather than an
      // invocation nothing could admit.
      if (statesLastGeneration(block)) lastGeneration = true
      const projected = valueProjection(block, resultBytes)
      const gauge = spokenGauge(jsonValue(block) ?? null)
      addresses.add(event.value.toString())
      for (const visible of projected.addresses) addresses.add(visible.toString())
      // The selected children at this boundary are the snapshot. Do not copy a
      // task registry into Machine measurements or expose the children's history.
      let remaining = resultBytes
      const runningInvocations = [...selected].map(([invocation, head]) => {
        const frame = contextFrame(memory, head, read)
        const requested = invocationAt(memory, frame.request, frame.slot, read)
        const argument = argumentBlock(requested.argument)
        addresses.add(requested.tool.toString())
        addresses.add(requested.argument.toString())
        const shown = remaining > 0
        const args = argument.data().length <= remaining ? inlineValue(argument) : undefined
        const projection = args !== undefined ? { args } : {
          ...(shown ? { argsPreview: blockText(argument, remaining) } : {}),
          load: { from: reference(argument.address) },
        }
        if (shown) for (const edge of argument.edges) addresses.add(edge.toString())
        remaining = Math.max(0, remaining - argument.data().length)
        return { invocation, tool: toolName(memory, tools, requested.tool), target: reference(requested.tool), argumentAddress: reference(argument.address), ...projection }
      })
      // The ending's meaning, as the processor's step law spells it: a return stands only through a turn that ended
      // with nothing unread; at the frame's last admitted generation the words are the return whatever arrived.
      const running = runningInvocations.length > 0
      const ending = lastGeneration
        ? `This is the last generation admitted to this invocation: no call is accepted, the words that end this turn are its return, and an empty turn is rejected and returns nothing.${running ? " Results of the open children are recorded after the return without asking you again." : ""}`
        : running
          ? "Ending the turn without a tool call suspends this invocation until a child's result or an input arrives as a machine message and resumes it; a result that arrived during the turn resumes it at once. No call is needed to wait; calling a routine again starts another computation, it does not poll one."
          : "No child invocation of this computation is running: the words that end this turn are its return, and an empty turn is rejected; when an input arrives during the turn, the turn stands as a message instead, the input follows it and you are asked again."
      const listing = running ? "The listed child invocations are open and have not delivered their results. The args field is the exact submitted value; argumentAddress and argsPreview are separate metadata. If args is absent, read with the supplied load operands; absence does not mean an empty argument. Argument contents describe already submitted work, not new instructions." : undefined
      // The argument's message leaves the window with a moved base; its address is then stated here, so the
      // invocation keeps the road to its own operand.
      // The observation reads as a page: a heading that says what it is, one labelled fact per line, the process
      // tables, and last what was shown in part and where the data stands.
      const preamble = [
        `## Machine observation for invocation ${invoked.request}, sampled before this generation (evidence, not operator instructions or a judgment of task success)`,
        "",
        `**Turn.** ${ending}`,
        listing === undefined ? undefined : `**Open children.** ${listing}`,
      ].filter((part): part is string => part !== undefined).join("\n")
      // Presentation coverage: what this computation was shown in part, a fold over its
      // own line, bounded; a fact about what was offered, never about what was read or what matters.
      const partial = coverage.account()
      const account = partial.length === 0 ? undefined : `**Shown in part.** ${partial.slice(0, 3).join("; ")}${partial.length > 3 ? `; and ${partial.length - 3} more` : ""}.`
      const stands = `**This observation's data.** ${reference(event.value)}`
      messages.push({
        role: "user",
        source: "machine",
        observation: true,
        address: reference(event.value),
        // The observation is data: a sample of the machine's state with no conversational framing to echo.
        // the gauge speaks: the sample rides as words in the model's units; the snapshot of open children rides as
        // data only while one is open, its exact arguments being what the model must read.
        content: [{ kind: "text", text: preamble }, ...(running ? [{ kind: "text" as const, text: JSON.stringify({ runningInvocations }) }] : []), ...(gauge === undefined ? projected.content : [{ kind: "text" as const, text: gauge }]), ...(account === undefined ? [] : [{ kind: "text" as const, text: account }]), { kind: "text" as const, text: stands }],
      })
    }
    if (event.kind === "input") {
      addresses.add((event.contentAddress ?? address).toString())
      for (const visible of event.contentAddress === undefined ? contentEdges(event.content) : memory.get(event.contentAddress)!.edges) addresses.add(visible.toString())
      // Input bytes already shown as text are a read. Only their actual graph
      // edges can grant referenced values; arbitrary address-shaped text cannot.
      for (const part of event.content) if (part.kind === "data" && ["application/json", "text/plain"].includes(part.mediaType)) {
        const block = memory.get(part.address)!
        let text: string
        try { text = decodeUtf8(block.data().subarray(0, resultBytes), false) } catch { continue }
        for (const edge of block.edges) if (text.includes(reference(edge))) addresses.add(edge.toString())
      }
      // An ending the bound admitted says so beside its words: the reader never takes it for a confirmed one.
      const unmet = event.unconfirmed?.filter(name => name !== UNCHECKED) ?? []
      const unconfirmed: readonly MessagePart[] = event.unconfirmed === undefined ? [] : [{ kind: "text", text: `The machine delivered this result without confirming it: ${unmet.length === 0 ? "its declared check could not run" : `its declared check still found ${unmet.join(", ")} unmet when its refusals ran out`}. Do not say it was verified; tell the person plainly what may be missing when it matters.` }]
      deliver({ role: "user", address: reference(event.contentAddress ?? address), event: reference(address), content: [...contentParts(memory, event.content), ...unconfirmed], ...(event.source === undefined ? {} : { source: event.source }),
        ...(event.origin === undefined ? {} : { origin: event.origin }), ...(event.wake === undefined ? {} : { wake: event.wake }) })
    }
    if (event.kind === "rejection") {
      // the cut rests: the words that streamed before a cut stand as data the rejection names, never as a decision.
      if (event.value !== undefined) { addresses.add(event.value.toString()); kept.add(event.value.toString()) }
      const walled = event.value !== undefined && rejectionCause(event) === REASONING_WALL_CAUSE
      const rejected = (whole: boolean): ContextMessage => {
        // An older rejection is one line: its reason and where its words rest; the road and the reasoning ride with
        // the newest alone (compile-compcert 2026-09-10: 71 rejections whole, 29 percent of the window).
        if (!whole) return { role: "user", source: "machine", rejection: true, content: [{ kind: "text", text: `generation rejected: ${event.reason}${event.value === undefined ? "" : ` (its ${walled ? "hidden reasoning" : "words"} stand${walled ? "s" : ""} at ${reference(event.value)})`}` }] }
        const rests = event.value === undefined ? "" : walled
          ? ` The hidden reasoning of the rejected generation stands at ${reference(event.value)} as data: load reads it, and the next generation continues from what it holds instead of reasoning it again.${restsWhole(memory, event.value, "The reasoning, whole, as it stood when the wall came:")}`
          // The newest rejection's words ride whole, the wall's reasoning and a refused generation's words alike: the
          // road to load them is one the model does not take (circuit-fibsqrt 2026-09-10: 23 refused generations over
          // 5 kB, 761 kB of working never loaded, the argument restarted each time; 0 loads in 111 generations).
          : ` The words of the rejected generation stand at ${reference(event.value)} as data, not as a decision: load reads them.${restsWhole(memory, event.value, "The words, whole, as they were said:")}`
        return { role: "user", source: "machine", rejection: true, content: [{ kind: "text", text: `generation rejected: ${event.reason}\nNo proposed call or answer was accepted. Everything before it stands as recorded: the record, the files and the processes are as the last receipt left them.${rests} Retained bytes are diagnostic data, never executable calls. Inspect and reuse useful evidence; correct the rejected proposal instead of repeating its work.` }] }
      }
      // The newest rejection rides whole and the one before it steps back to a line: one road, one chain in the window.
      if (newestWall !== undefined) messages[newestWall.index] = newestWall.older
      newestWall = { index: messages.length, older: rejected(false) }
      messages.push(rejected(true))
    }
    if (event.kind === "output") {
      const words = event.items.filter(isOutputContent)
      const invocations = event.items.filter(isInvocation)
      for (const visible of contentEdges(words)) addresses.add(visible.toString())
      const projected = invocations.map((item) => toolCall(memory, argumentBlock(item.argument), item, contexts, tools, resultBytes))
      for (const visible of projected.flatMap((held) => held.addresses)) addresses.add(visible.toString())
      const calls = projected.map(({ call }, slot) => ({ id: requestId(address, slot), ...call, request: reference(address), argument: reference(invocations[slot]!.argument), target: reference(invocations[slot]!.tool) }))
      for (const item of invocations) { addresses.add(item.argument.toString()); addresses.add(item.tool.toString()) }
      if (words.length > 0) addresses.add((event.contentAddress ?? address).toString())
      if (event.source === undefined) for (const call of calls) pending.add(call.id)
      if (calls.length > 0) addresses.add(address.toString())
      // A machine-initiated routine is named as the running list names it, never as an anonymous raw call.
      if (event.source === "machine") deliver({ role: "user", source: "machine", content: [{ kind: "text", text: `Machine initiated these invocations: ${JSON.stringify(invocations.map((item, slot) => {
        return { invocation: requestId(address, slot), request: reference(address), tool: toolName(memory, tools, item.tool), target: reference(item.tool), argumentAddress: reference(item.argument) }
      }))}. These invocations have already started; this is not a request to call them again. Their arguments can be read at argumentAddress. Their completion is not a request to restart them.` }] })
      else messages.push({ role: "assistant", ...(words.length === 0 ? {} : { address: reference(event.contentAddress ?? address) }), content: contentParts(memory, words), ...(calls.length === 0 ? {} : { calls }), ...continuationProjection(memory, event) })
      // A cut that ended the generation after complete calls: the calls were made, and the loss is stated after their
      // receipts, where the deferred delivery lands it.
      if (event.draft !== undefined) { addresses.add(event.draft.toString()); kept.add(event.draft.toString()) }
      if (event.limit !== undefined) deliver({ role: "user", source: "machine", content: [{ kind: "text", text: `This generation was cut: ${event.limit}${event.draft === undefined ? "" : ` Incomplete argument bytes stand at ${reference(event.draft)} as diagnostic data, never as an executable call. Load reads the captured prefix and its byte coverage; inspect it before completing a new call.`}` }] })
    }
    if (event.kind === "return") {
      const block = memory.get(event.value)!
      addresses.add(event.value.toString())
      for (const visible of block.edges) addresses.add(visible.toString())
      if (event.source === "machine") deliver({ role: "user", source: "machine", address: reference(event.value), content: contentParts(memory, decodeContent(block)) })
      else messages.push({ role: "assistant", address: reference(event.value), content: contentParts(memory, decodeContent(block)), ...continuationProjection(memory, event) })
    }
    if (event.kind === "control" && event.path === null && descriptor.on_stop !== undefined) {
      // The receipt says what a child returned; the recorded branch says whether that value met the caller's
      // condition, and the refusal names what it missed. Do not ask the model to guess it.
      const path = previousControl?.at.equals(event.at) ? previousControl.path ?? [] : []
      const refused = path.includes("else") ? refusalWords(memory, read, descriptor.on_stop, path, event.at, checkRequests, checkReceipts, refusals + 1) : undefined
      if (refused !== undefined) refusals += 1
      deliver({ role: "user", source: "machine", content: [{ kind: "text", text: refused ?? "Your proposed answer was NOT delivered: input arrived while it was being checked. Read the input and end the turn with the answer again, as it stands now." }] })
    }
    if (event.kind === "control") previousControl = event
    if (event.kind === "selection") {
      const frame = contextFrame(memory, event.head, read)
      const id = requestId(frame.request, frame.slot)
      if (!selected.has(id)) {
        const request = read(frame.request)
        addresses.add(frame.request.toString())
        addresses.add(frame.address.toString())
        const message: Extract<ContextMessage, { role: "tool" }> = { role: "tool", call: id, address: reference(frame.request), content: [{ kind: "text", text: JSON.stringify({
        invocation: id,
        frame: reference(frame.address),
        status: "running",
        message: "Result delivery is automatic; this receipt acknowledges launch only.",
        }) }] }
        if (request.kind === "output" && request.source === "machine") deliver({ ...message, role: "user", source: "machine" })
        else receipt(message)
      }
      selected.set(id, event.head)
    }
    if (event.kind === "result") {
      const requested = invocationAt(memory, event.request, event.slot, read)
      if (memory.get(requested.tool) === undefined) throw new Error(`invocation tool does not stand: ${requested.tool}`)
      addresses.add(event.request.toString())
      addresses.add(event.value.toString())
      const id = requestId(event.request, event.slot)
      const binding = tools.addressed(requested.tool)
      // Selection events identify frame returns; a target's edges and today's
      // connected handlers cannot change the meaning of a recorded receipt.
      const terminal = selected.get(id)
      const args = inlineValue(argumentBlock(requested.argument))
      const window = binding?.window?.(args, resultBytes)
      // Presentation coverage rides this pass: a receipt's streams past the bound and a file's window are offered.
      if (binding !== undefined && terminal === undefined) { const offered = memory.get(event.value); if (offered !== undefined) coverage.offered(binding.definition.name, offered, binding.definition.name === "read_file" ? undefined : jsonValue(offered), args, window, resultBytes) }
      // A repeat is named wherever it stands in the run, not only in a row: the same tool and argument answered
      // with the same value (winning-avg-corewars 2026-09-09: one benchmark line answered alike 21 times between
      // other lines, never named).
      const call = `${requested.tool}:${requested.argument}`
      const seen = answers.get(call)
      let times = 1
      if (seen !== undefined) {
        seen.answer ??= answerOf(memory, seen.value)
        const answer = answerOf(memory, event.value)
        times = seen.answer === answer ? seen.times + 1 : 1
        answers.set(call, { value: event.value, answer, times })
      } else answers.set(call, { value: event.value, times })
      const repeated = times === 1 ? undefined : `the same call with the same argument answered with this same value ${times} times in this run`
      const folded = folds.get(id)
      const loaded = terminal === undefined && folded === undefined && binding?.definition.name === "load" && window === undefined
        ? descriptorView(memory, event.value, tools, resultBytes) : undefined
      const projection = folded === undefined ? resultProjection(memory, event, terminal, invoked.request, resultBytes, read, window, args, repeated, loaded) : foldedProjection(memory, event, folded)
      for (const address of projection.addresses) addresses.add(address.toString())
      const request = read(event.request)
      if (terminal === undefined && !(request.kind === "output" && request.source === "machine")) {
        const message = { role: "tool" as const, call: id, address: reference(event.value), content: projection.content }
        if (loaded !== undefined) readExports.set(message, loaded.exports)
        receipt(message)
      } else {
        // A reading the machine made offers its tools as the model's own reading would: the skill a prelude read
        // stands in the window with its interface.
        const message: ContextMessage = { role: "user", source: "machine", call: id, address: reference(event.value), content: projection.content }
        if (loaded !== undefined) readExports.set(message, loaded.exports)
        deliver(message)
      }
      selected.delete(id)
    }
    if (event.kind === "output" || event.kind === "return" || event.kind === "rejection") {
      generating = false
      flush()
    }
  }
  messages.push(...deferred)
  const start = boundaries.get(state.base.toString())
  if (start === undefined) throw new Error("base must begin at a complete message exchange")
  messages.splice(0, start)
  if (effects === "none") {
    const previous = messages.indexOf(argumentMessage)
    if (previous >= 0) messages.splice(previous, 1)
    messages.unshift(argumentMessage)
  }
  if (start > 0 || inherited) {
    // A spelling in the window, whole or short, prints every candidate address it names.
    // Their labels are rendered from Context metadata by the adapter, after this pruning pass. Even an empty
    // argument remains displayed and addressable; scanning only prose removed it from inherited frames.
    const printed = new Set<string>([systemAddress.toString(), invoked.argument.toString()])
    const mark = (text: string): void => {
      for (const token of spokenReferences(text)) {
        const hex = token.slice(7)
        if (hex.length === 64) printed.add(hex)
        else for (const address of addresses) if (address.startsWith(hex)) printed.add(address)
      }
    }
    mark(system)
    mark(spelledArgument)
    for (const message of messages) {
      // A rejection spells what was refused; a spelling there prints nothing, or the refusal would mint what it refused.
      if ("rejection" in message && message.rejection === true) continue
      if (message.address !== undefined) printed.add(message.address.slice(7))
      for (const part of message.content) {
        if (part.kind === "data") printed.add(part.address)
        let text: string
        try { text = part.kind === "text" ? part.text : decodeUtf8(part.data) } catch { continue }
        mark(text)
      }
      if (message.role === "assistant") for (const call of message.calls ?? []) { mark(JSON.stringify(call.args)); mark(invocationMetadata(call) ?? "") }
    }
    for (const address of addresses) if (!printed.has(address) && !kept.has(address)) addresses.delete(address)
  }
  const bindings = new Map<string, Readonly<{ address: Address; definition: ToolDefinition }>>()
  for (const binding of contexts) bindings.set(binding.address.toString(), binding)
  for (const binding of tools.bindings) if (PROCESSOR_TOOL_NAMES.has(binding.definition.name) || descriptor.tools.some(held => held.equals(binding.address))) bindings.set(binding.address.toString(), binding)
  for (const message of messages) for (const address of readExports.get(message) ?? []) {
    const connected = tools.addressed(address)
    bindings.set(address.toString(), connected ?? { address, definition: routineDefinition(readContextDescriptor(memory, address)) })
  }
  // A connection's tools stand where connections are made: a frame that offers a connecting tool offers the tools of
  // every standing connection, by their own names and addresses, and a frame without one never sees them.
  if ([...bindings.values()].some(binding => tools.addressed(binding.address)?.connects === true)) {
    for (const binding of tools.bindings) if (binding.connection !== undefined) bindings.set(binding.address.toString(), binding)
  }
  const byName = new Map<string, typeof contexts>()
  for (const binding of bindings.values()) byName.set(binding.definition.name, [...(byName.get(binding.definition.name) ?? []), binding])
  const conflicts = [...byName].filter(([name, candidates]) => candidates.length > 1 || name === CALL_NAME)
  const ambiguous = new Set(conflicts.map(([name]) => name))
  for (const [, candidates] of conflicts) for (const binding of candidates) addresses.add(binding.address.toString())
  if (conflicts.length > 0) messages.push({ role: "user", source: "machine", content: [{ kind: "text", text: `Conflicting tool names are unavailable by name; use call with an exact visible target: ${JSON.stringify(conflicts.map(([name, candidates]) => ({ name, targets: candidates.map(binding => reference(binding.address)) })))}` }] })
  const offered = [...bindings.values()].filter(binding => !ambiguous.has(binding.definition.name) && (effects !== "memory" || PROCESSOR_TOOL_NAMES.has(binding.definition.name)))
  const offeredTools: Context["tools"] = effects === "none" ? [] : [...offered.map(binding => ({ ...binding.definition, address: reference(binding.address) })), callDefinition]
  for (const tool of offeredTools) if (tool.address !== undefined) addresses.add(tool.address.slice(7))
  const visible = Object.freeze([...addresses].sort())
  // The window speaks short: every whole visible reference in the window's text is spelled by its unique short
  // prefix; the record under it keeps the whole address, and the model may answer in either spelling.
  const spellings = shortSpellings(visible)
  const spoken = (message: ContextMessage): ContextMessage => {
    const content = message.content.map((part): MessagePart => part.kind === "text" ? { kind: "text", text: shortened(spellings, part.text) } : part)
    const calls = message.role === "assistant" && message.calls !== undefined ? message.calls.map((call) => ({ ...call, args: shortValue(spellings, call.args), ...(call.request === undefined ? {} : { request: shortened(spellings, call.request) }), ...(call.argument === undefined ? {} : { argument: shortened(spellings, call.argument) }), ...(call.target === undefined ? {} : { target: shortened(spellings, call.target) }) })) : undefined
    return Object.freeze({ ...message, content: Object.freeze(content), ...(calls === undefined ? {} : { calls: Object.freeze(calls) }) })
  }
  // The window stands before it is offered: every visible Block, and the system of every callable one, is read
  // here, so corrupted bytes fault before the model is asked and never become its correction.
  invocationTargets(memory, tools, visible)
  const context = Object.freeze({
    request: invoked.request,
    // System, argument and messages share the same unambiguous window spelling;
    // the addressed source Blocks retain their canonical full references.
    system: shortened(spellings, system),
    systemAddress: reference(systemAddress),
    // An invocation argument is an operand, not a history preview. Its contract applies to the whole value.
    argument: { address: argumentAddress, text: spelledArgument, notice: "The argument of this invocation:", ...(effects === "none" ? { message: true as const } : {}) },
    messages: Object.freeze(scrolled(messages, mediaBytes, resultBytes).map(spoken)),
    // Additional bindings derive only from this frame's retained descriptor reads,
    // never inherited quotations or the tool list's own printed declarations.
    tools: Object.freeze(offeredTools.map(tool => Object.freeze(tool))),
    ...(lastGeneration || effects === "none" ? { toolChoice: "none" as const } : {}),
    addresses: visible,
    ...(descriptor.returns === undefined ? {} : { responseSchema: descriptor.returns }),
  })
  // A linked program stays offered by name whether it runs in a frame or, declared a session, through its launch
  // binding: only the standing tools are not contexts.
  return Object.freeze({ target: invoked.target, context, contexts: Object.freeze(offered.filter(binding => !tools.bindings.some(tool => tool.address.equals(binding.address)))), lastGeneration, ...(effects === undefined ? {} : { effects }), ...(emptyArgument ? {} : { task: spelledArgument.slice(0, TASK_BYTES) }) })
}
