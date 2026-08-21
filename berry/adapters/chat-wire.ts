import type { Hash, Json } from "../tape/hash.ts"
import { digestOf, isJsonRecord } from "../tape/hash.ts"
import type { Completion, Name } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Context } from "../processor/compile.ts"
import type { ToolDefinition } from "../processor/handler.ts"
import { INSTRUCTION_TOOLS } from "../processor/instructions.ts"
import type { Listener } from "../model/model.ts"
import { BRACKETED_ADDRESS_REFERENCE } from "../processor/address-reference.ts"

/**
 * The chat dialect (§4), transport-free: the one translation between the
 * canonical vocabulary and the chat-completions wire — vendor notations die
 * here and the machine never sees them. The trap table projects as wire
 * tools, narrowed by the mask (§5). Calls pair with results by the
 * machine's own topology: the wire call id IS the trap output's tape
 * address. Vendor adapters (openai, openrouter) carry this dialect over
 * their own official libraries.
 */

/** One part's wire notation: text speaks, json writes itself, a block
 * part writes its address (bind or load reads it back). */
const textOfPart = (part: Json): string | undefined => {
  if (!isJsonRecord(part)) return undefined
  if (part["kind"] === "text" && typeof part["text"] === "string") return part["text"]
  if (part["kind"] === "json") return JSON.stringify(part["value"])
  if (part["kind"] === "block" && typeof part["block"] === "string") return part["block"]
  return undefined
}

/** Flatten canonical content parts into wire text — every part through
 * the one writer. */
export const textOfParts = (content: Json): string => {
  if (!Array.isArray(content)) return ""
  const inlineAddresses: string[] = []
  for (const part of content) {
    if (!isJsonRecord(part) || part["kind"] !== "text" || typeof part["text"] !== "string") continue
    for (const match of part["text"].matchAll(BRACKETED_ADDRESS_REFERENCE)) {
      if (match[1] !== undefined) inlineAddresses.push(match[1].replace(/^sha256:/i, "").toLowerCase())
    }
  }
  const out: string[] = []
  for (const part of content) {
    if (isJsonRecord(part) && part["kind"] === "block" && typeof part["block"] === "string") {
      const digest = part["block"].replace(/^sha256:/, "").toLowerCase()
      if (inlineAddresses.some((written) => digest.startsWith(written))) continue
    }
    const held = textOfPart(part)
    if (held !== undefined) out.push(held)
  }
  return out.join("\n")
}

/** Vision (§4): the model's view of the blob store, configured at composition
 * for a model whose catalog entry reads images. A block part naming an
 * image descriptor unfolds into the dialect's image at the wire — the
 * bytes resolve through their checksum address, so the rendered request
 * is as deterministic as the compile that named it. */
export type Vision = Readonly<{
  read: BlockReader
  bytes: Pick<BlobStore, "read" | "has">
  /** The model's own read modalities from the catalog — the unfold is
   * granted per modality, never guessed: a model that reads image unfolds
   * image descriptors, one that reads video unfolds video too. */
  reads: readonly string[]
}>

/** The media grammar of the dialect, one row per modality: the declared
 * type's prefix, the catalog modality that grants it, and the wire part
 * it unfolds into. One table — a second statement would let a modality
 * unfold for a model that never declared it. */
const MEDIA_PARTS: readonly Readonly<{ prefix: string; modality: string; type: string; key: string }>[] = [
  { prefix: "image/", modality: "image", type: "image_url", key: "image_url" },
  { prefix: "video/", modality: "video", type: "video_url", key: "video_url" },
]

/** The modalities the table grants — the composition gates a model's vision
 * by THIS list, never by a hand-enumerated twin. */
export const MEDIA_MODALITIES: readonly string[] = MEDIA_PARTS.map((held) => held.modality)

/** The most bytes one media unit unfolds into a request — roughly a
 * provider's request ceiling; past it the descriptor stays compact with
 * the skip stated. The blob store itself admits a gibibyte. */
export const VISION_LIMIT_BYTES = 20 * 1024 * 1024

/** The one unfold: a block part naming a media descriptor the model reads
 * becomes the dialect's media part, its bytes resolved through the
 * checksum address. A media unit the model CANNOT take — a modality the
 * catalog never granted, a size past the ceiling — is a stated skip:
 * the address with the reason and the transform road beside it, because
 * a written descriptor looks the same whether or not bytes rode with it
 * (the legacy's image-only model, handed a pdf in silence, text-mined
 * garbled watermark prose while pages-as-images stood one program
 * away). Anything else — a non-media block, a payload whose key died —
 * stays unrendered here and writes its bare address on the text wire. */
const mediaOf = (part: Json, vision: Vision): Readonly<{ media: Json } | { skip: string }> | undefined => {
  if (!isJsonRecord(part) || part["kind"] !== "block" || typeof part["block"] !== "string") return undefined
  const address = part["block"]
  const held = vision.read(address as never)
  if (held === undefined || held.body.kind !== "bytes") return undefined
  const body = held.body
  const row = MEDIA_PARTS.find((media) => body.mediaType.startsWith(media.prefix))
  if (row === undefined || !vision.bytes.has(body.blob)) return undefined
  if (!vision.reads.includes(row.modality)) {
    return { skip: `${address} (${body.mediaType}, ${body.size} bytes — ${row.modality} is not a modality this model reads [${vision.reads.join(", ")}]; a program can transform it into one it reads, frames or pages as images)` }
  }
  if (body.size > VISION_LIMIT_BYTES) {
    return { skip: `${address} (${body.mediaType}, ${body.size} bytes — past the ${VISION_LIMIT_BYTES}-byte vision limit; a program can cut, scale or transcode it)` }
  }
  const url = `data:${body.mediaType};base64,${Buffer.from(vision.bytes.read(body.blob)).toString("base64")}`
  return { media: { type: row.type, [row.key]: { url } } }
}

/** A user message's wire content. Without vision — or without any image
 * standing — the plain string it always was: the wire (and its cache
 * prefix) never moves for text. With vision, an image descriptor's block
 * part becomes the dialect's image part at its own place among the
 * words; a stated skip takes the address's place in the words. */
const userContent = (content: Json, vision: Vision | undefined): Json => {
  if (vision === undefined || !Array.isArray(content)) return textOfParts(content)
  const out: Json[] = []
  const words: string[] = []
  const flush = (): void => {
    if (words.length > 0) {
      out.push({ type: "text", text: words.join("\n") })
      words.length = 0
    }
  }
  let saw = false
  for (const part of content) {
    const unfolded = mediaOf(part, vision)
    if (unfolded !== undefined && "media" in unfolded) {
      flush()
      out.push(unfolded.media)
      saw = true
      continue
    }
    const message = unfolded === undefined ? textOfPart(part) : unfolded.skip
    if (message !== undefined) words.push(message)
  }
  if (!saw) return words.join("\n") // no picture rode: the plain string, a stated skip standing where its address stood
  flush()
  return out as unknown as Json
}

/** A result's media: what a vision model sees behind the parts a
 * handler returned (a loaded frame, a screenshot its own program took).
 * The dialect's tool message carries text alone, so the pictures ride a
 * user message the moment the bundle's last pair commits — each captioned
 * by the very address the tool message wrote, so picture and result
 * pair by the machine's own notation; a stated skip rides as its words.
 * Bought live: a model that reads images loaded six frames and saw six
 * addresses — it described pictures it had never been shown. Blind, or
 * nothing to see: nothing rides. */
const visionOf = (content: Json, vision: Vision | undefined): Json[] => {
  if (vision === undefined || !Array.isArray(content)) return []
  const out: Json[] = []
  for (const part of content) {
    const unfolded = mediaOf(part, vision)
    if (unfolded === undefined) continue
    if ("media" in unfolded) out.push({ type: "text", text: (part as { block: string })["block"] }, unfolded.media)
    else out.push({ type: "text", text: unfolded.skip })
  }
  return out
}

type WireMessage = { [key: string]: Json }

/** The address column on the wire (§8): the compile stamps each window
 * message with its record's short id, and the dialect renders it as one
 * leading `[id]` line — the notation the manual teaches. The machine
 * stamps ids and only the machine: readCompletion strips a mimicked
 * leading id-line from a model's own words, so the echo class dies at
 * the reader instead of polluting the tape. */
const stampOf = (message: Readonly<{ [key: string]: Json }>): string => (typeof message["id"] === "string" ? `[${message["id"]}]\n` : "")

/** Prefix a message's wire content with its stamp — the plain string
 * road and the vision-array road through one door. */
const stamped = (stamp: string, content: Json): Json => {
  if (stamp === "") return content
  if (typeof content === "string") return content === "" ? stamp.trimEnd() : stamp + content
  if (Array.isArray(content)) return [{ type: "text", text: stamp.trimEnd() }, ...content]
  return content === null ? stamp.trimEnd() : content
}

/** A bare twelve-hex token at byte zero is the address-column echo, even
 * when a provider drops the separator before the first output token. The
 * leading form is reserved for the column; an inline address follows text
 * or uses the full `sha256:` notation. */
const ADDRESS_COLUMN_ECHO = /^\[[0-9a-f]{12}\](?:\r?\n|[ \t])?/i

/** The dialect caps a call id at 64 characters; a call is a tape address
 * (the decode law writes it sha256:<64 hex>), so the bare digest IS the
 * address inside the cap for a lone call — still assigned by our own tape,
 * never by the wire. A bundle's slots suffix the index over a clipped
 * digest: still unique per output, still inside the cap. */
const wireCallId = (call: string, at: number, bundled: boolean): string => {
  const digest = digestOf(call as Hash)
  return bundled ? `${digest.slice(0, 56)}_${at}` : digest
}

/** Render the canonical context onto the wire. A trap output and its result
 * always ride the trace in the same breath (§3 pairing law), so pairing is
 * positional: the result's call — the trap output's tape address — becomes
 * the wire call id on both sides. A result whose trap fell outside the
 * window (the after cursor cut it) renders as delivered information. */
export const wireMessages = (context: Context, vision?: Vision): readonly WireMessage[] => {
  const out: WireMessage[] = []
  const system = context.system.map((held) => textOfParts(held)).filter((held) => held !== "")
  if (system.length > 0) out.push({ role: "system", content: system.join("\n\n") })

  // the pending bundle: the assistant message's calls, attached to the
  // wire the moment its FIRST result arrives, each later result consuming
  // its own slot by `at`; the media its results carry ride once, after
  // the last result — the dialect admits no other role between the pairs
  let pending: { at: number; calls: readonly { tool: string; args: Json }[]; served: number; media: Json[] } | undefined
  // THE LIVE REGION — vision is derived, never a flag: bytes unfold only
  // behind the last assistant message, for the results of the bundle
  // this completion continues and the inputs it answers. Everything
  // older writes its address and carries nothing — a video answered
  // three turns ago rides no further request (the legacy's law: after
  // the next assistant settles, a read returns to compact form); `load`
  // the address to look again.
  const live = context.messages.reduce<number>((at, message, index) => (isJsonRecord(message) && message["role"] === "assistant" ? index : at), -1)
  for (const [index, message] of context.messages.entries()) {
    if (!isJsonRecord(message)) continue
    const eyes = index > live ? vision : undefined
    const role = message["role"]
    if (role === "user") {
      out.push({ role: "user", content: stamped(stampOf(message), userContent(message["content"] ?? null, eyes)) })
      pending = undefined
    } else if (role === "assistant") {
      const text = textOfParts(message["content"] ?? null)
      const spoken = stamped(stampOf(message), text === "" ? null : text)
      out.push({ role: "assistant", content: spoken === "" ? null : spoken })
      const lone = message["call"]
      const bundle = message["calls"]
      const calls = Array.isArray(bundle)
        ? (bundle.filter(isJsonRecord) as { tool: string; args: Json }[])
        : isJsonRecord(lone)
          ? [lone as { tool: string; args: Json }]
          : []
      pending = calls.length === 0 ? undefined : { at: out.length - 1, calls, served: 0, media: [] }
    } else if (role === "result") {
      const call = typeof message["call"] === "string" ? message["call"] : ""
      const text = textOfParts(message["content"] ?? null)
      const media = visionOf(message["content"] ?? null, eyes)
      if (pending !== undefined && call !== "") {
        const bundled = pending.calls.length > 1
        const assistant = out[pending.at] as WireMessage
        if (assistant["tool_calls"] === undefined) {
          assistant["tool_calls"] = pending.calls.map(
            (held, at): Json => ({
              id: wireCallId(call, at, bundled),
              type: "function",
              function: { name: held.tool, arguments: JSON.stringify(held.args ?? {}) },
            }),
          ) as unknown as Json
        }
        const slot = typeof message["at"] === "number" ? message["at"] : pending.served
        pending.served += 1
        out.push({ role: "tool", tool_call_id: wireCallId(call, slot, bundled), content: stamped(stampOf(message), text) })
        pending.media.push(...media)
        if (pending.served >= pending.calls.length) {
          if (pending.media.length > 0) out.push({ role: "user", content: pending.media })
          pending = undefined
        }
      } else {
        // the window begins mid-pair: delivered information, not a wire pair
        out.push({ role: "user", content: stamped(stampOf(message), media.length === 0 ? text : [{ type: "text", text }, ...media]) })
        pending = undefined
      }
    }
  }
  return out
}

/** The trap table's wire projection, narrowed by the mask — the
 * machine instructions and the configured user tools ride the same law. */
export const wireTools = (mask?: readonly Name[], extra: readonly ToolDefinition[] = []): readonly Json[] =>
  [...Object.entries(INSTRUCTION_TOOLS).map(([name, held]) => ({ name, ...held })), ...extra]
    .filter((held) => mask === undefined || mask.includes(held.name))
    .map((held) => ({ type: "function", function: { name: held.name, description: held.description, parameters: held.parameters } }) as unknown as Json)

/**
 * THE STREAM FOLD: the dialect's chunks into the ONE payload shape
 * readCompletion reads — text deltas concatenate, a tool call's fragments
 * join by their slot index, the finish reason is the last one stated,
 * usage is the provider's final word. Every text delta reaches the model's
 * watch as it arrives (the transient; the record is what the fold
 * assembled — never what was watched). Reasoning is aliveness, never
 * content: its running size reaches the watch, and it never enters the
 * payload. A delta field nobody consumed is counted by name and handed
 * back, so the caller can warn at the end — a silently vanished channel
 * is the same lie as a silent empty success (the legacy's
 * reasoning_details, ~1000 chars a pass, invisible to every gauge).
 */
export const foldStream = async (
  chunks: AsyncIterable<Json>,
  listener?: Listener,
): Promise<Readonly<{ payload: Json; unconsumed: Readonly<{ [field: string]: number }> }>> => {
  let content = ""
  let textPrefix: "candidate" | "separator" | "content" = "candidate"
  let textBuffer = ""
  const appendText = (value: string, final = false): void => {
    textBuffer += value
    if (textPrefix === "candidate") {
      const possibleColumn = /^\[[0-9a-f]{0,12}$/i.test(textBuffer)
      if (!final && textBuffer.length < 14 && possibleColumn) return
      if (/^\[[0-9a-f]{12}\]/i.test(textBuffer)) {
        textBuffer = textBuffer.slice(14)
        textPrefix = "separator"
      } else {
        textPrefix = "content"
      }
    }
    if (textPrefix === "separator") {
      if (!final && (textBuffer === "" || textBuffer === "\r")) return
      textBuffer = textBuffer.replace(/^(?:\r?\n|[ \t])/, "")
      textPrefix = "content"
    }
    if (textPrefix === "content" && textBuffer !== "") {
      content += textBuffer
      listener?.({ kind: "delta", text: textBuffer })
      textBuffer = ""
    }
  }
  const calls = new Map<number, { id?: string; name: string; arguments: string }>()
  let finish: Json = null
  let usage: Json | undefined
  let reasoning = 0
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
        if (typeof value === "string" && value !== "") {
          appendText(value)
        }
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
        }
      } else if (field === "reasoning" || field === "reasoning_content") {
        if (typeof value === "string") {
          reasoning += value.length
          listener?.({ kind: "reasoning", chars: reasoning })
        }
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

/** Read a vendor completion into the canonical vocabulary. Every dialect
 * word dies here: finish reasons map to the tape's stop notations, the
 * first tool call is the trap, arguments parse tolerantly. Vendor QUIRKS
 * do not live here — a provider's own noise dies in that provider's
 * adapter, before this reader. */
export const readCompletion = (payload: Json): Completion => {
  const root = isJsonRecord(payload) ? payload : {}
  const choices = root["choices"]
  const choice = Array.isArray(choices) && choices.length > 0 ? choices[0] : undefined
  const held = isJsonRecord(choice) ? choice : {}
  const message = isJsonRecord(held["message"]) ? held["message"] : {}

  const content: { kind: "text"; text: string }[] = []
  if (typeof message["content"] === "string" && message["content"] !== "") {
    const spoken = message["content"].replace(ADDRESS_COLUMN_ECHO, "")
    if (spoken !== "") content.push({ kind: "text", text: spoken })
  }

  const wireCalls = message["tool_calls"]
  if (Array.isArray(wireCalls) && wireCalls.length > 0) {
    // THE BUNDLE: every tool call the model issued, in its own order —
    // one reads as the lone `call` grammar, several as `calls`
    const bundle = wireCalls.map((held): Readonly<{ tool: string; args: Json }> => {
      const call = isJsonRecord(held) ? held : {}
      const fn = isJsonRecord(call["function"]) ? call["function"] : {}
      const written = typeof fn["name"] === "string" ? fn["name"] : ""
      const tool = written.replace(/^(functions?[./]|tools[./])/, "") // tools/<name> and <name> are the same tool
      let args: Json = null
      const raw = fn["arguments"]
      if (typeof raw === "string") {
        try {
          args = JSON.parse(raw) as Json
        } catch {
          args = raw // the services read tolerantly and state on the fault
        }
      } else if (raw !== undefined) {
        args = raw
      }
      return { tool, args }
    })
    return bundle.length === 1 ? { stop: "trap", content, call: bundle[0] as { tool: string; args: Json } } : { stop: "trap", content, calls: bundle }
  }

  const reason = held["finish_reason"]
  const stop = reason === "length" ? "watchdog" : reason === "content_filter" ? "policy" : "halt"
  return { stop, content }
}
