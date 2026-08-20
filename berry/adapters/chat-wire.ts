import type { Hash, Json } from "../tape/hash.ts"
import { digestOf, isJsonRecord } from "../tape/hash.ts"
import type { Completion, Name } from "../tape/block.ts"
import type { Bytes } from "../tape/bytes.ts"
import type { BlockReader } from "../processor/fold.ts"
import type { Context } from "../processor/compile.ts"
import type { ToolWire } from "../processor/instructions.ts"
import { INSTRUCTION_WIRE } from "../processor/instructions.ts"

/**
 * The chat dialect (§4), transport-free: the one translation between the
 * canonical vocabulary and the chat-completions wire — vendor spellings die
 * here and the machine never sees them. The trap table projects as wire
 * tools, narrowed by the mask (§5). Calls pair with results by the
 * machine's own topology: the wire call id IS the trap output's tape
 * address. Vendor adapters (openai, openrouter) carry this dialect over
 * their own official libraries.
 */

/** One part's wire spelling: text speaks, json spells itself, a block
 * part spells its address (bind or load reads it back). */
const spellPart = (part: Json): string | undefined => {
  if (!isJsonRecord(part)) return undefined
  if (part["kind"] === "text" && typeof part["text"] === "string") return part["text"]
  if (part["kind"] === "json") return JSON.stringify(part["value"])
  if (part["kind"] === "block" && typeof part["block"] === "string") return part["block"]
  return undefined
}

/** Flatten canonical content parts into wire text — every part through
 * the one speller. */
export const textOfParts = (content: Json): string => {
  if (!Array.isArray(content)) return ""
  const out: string[] = []
  for (const part of content) {
    const held = spellPart(part)
    if (held !== undefined) out.push(held)
  }
  return out.join("\n")
}

/** Vision (§4): the seat's sight of the byte plane, seated at composition
 * for a model whose catalog entry reads images. A block part naming an
 * image descriptor unfolds into the dialect's image at the wire — the
 * bytes resolve through their checksum address, so the rendered request
 * is as deterministic as the compile that named it. */
export type Vision = Readonly<{
  read: BlockReader
  bytes: Pick<Bytes, "read" | "has">
  /** The seat's own read modalities from the catalog — the unfold is
   * granted per modality, never guessed: a seat that reads image unfolds
   * image descriptors, one that reads video unfolds video too. */
  reads: readonly string[]
}>

/** The media grammar of the dialect, one row per modality: the declared
 * type's prefix, the catalog modality that grants it, and the wire part
 * it unfolds into. One table — a second spelling would let a modality
 * unfold for a seat that never declared it. */
const MEDIA_PARTS: readonly Readonly<{ prefix: string; modality: string; type: string; key: string }>[] = [
  { prefix: "image/", modality: "image", type: "image_url", key: "image_url" },
  { prefix: "video/", modality: "video", type: "video_url", key: "video_url" },
]

/** The modalities the table grants — the composition gates a seat's sight
 * by THIS list, never by a hand-enumerated twin. */
export const MEDIA_MODALITIES: readonly string[] = MEDIA_PARTS.map((held) => held.modality)

/** The most bytes one media unit unfolds into a request — roughly a
 * provider's request ceiling; past it the descriptor stays compact with
 * the skip stated. The plane itself admits a gibibyte. */
export const SIGHT_CEILING_BYTES = 20 * 1024 * 1024

/** The one unfold: a block part naming a media descriptor the seat reads
 * becomes the dialect's media part, its bytes resolved through the
 * checksum address. A media unit the seat CANNOT take — a modality the
 * catalog never granted, a size past the ceiling — is a stated skip:
 * the address with the reason and the transform road beside it, because
 * a spelled descriptor looks the same whether or not bytes rode with it
 * (the legacy's image-only seat, handed a pdf in silence, text-mined
 * garbled watermark prose while pages-as-images stood one program
 * away). Anything else — a non-media block, a payload whose key died —
 * stays unspelled here and spells its bare address on the text wire. */
const mediaOf = (part: Json, vision: Vision): Readonly<{ media: Json } | { skip: string }> | undefined => {
  if (!isJsonRecord(part) || part["kind"] !== "block" || typeof part["block"] !== "string") return undefined
  const address = part["block"]
  const held = vision.read(address as never)
  if (held === undefined || held.body.kind !== "bytes") return undefined
  const body = held.body
  const row = MEDIA_PARTS.find((media) => body.mediaType.startsWith(media.prefix))
  if (row === undefined || !vision.bytes.has(body.blob)) return undefined
  if (!vision.reads.includes(row.modality)) {
    return { skip: `${address} (${body.mediaType}, ${body.size} bytes — ${row.modality} is not a modality this seat reads [${vision.reads.join(", ")}]; a program can transform it into one it reads, frames or pages as images)` }
  }
  if (body.size > SIGHT_CEILING_BYTES) {
    return { skip: `${address} (${body.mediaType}, ${body.size} bytes — past the ${SIGHT_CEILING_BYTES}-byte sight ceiling; a program can cut, scale or transcode it)` }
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
  const spelled = textOfParts(content)
  if (vision === undefined || !Array.isArray(content)) return spelled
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
    const word = unfolded === undefined ? spellPart(part) : unfolded.skip
    if (word !== undefined) words.push(word)
  }
  if (!saw) return words.join("\n") // no picture rode: the plain string, a stated skip standing where its address stood
  flush()
  return out as unknown as Json
}

/** A result's sight: the media a sighted seat sees behind the parts a
 * handler returned (a loaded frame, a screenshot its own program took).
 * The dialect's tool message carries text alone, so the pictures ride a
 * user message the moment the bundle's last pair lands — each captioned
 * by the very address the tool message spelled, so picture and result
 * pair by the machine's own spelling; a stated skip rides as its words.
 * Bought live: a seat that reads images loaded six frames and saw six
 * addresses — it described pictures it had never been shown. Blind, or
 * nothing to see: nothing rides. */
const sightOf = (content: Json, vision: Vision | undefined): Json[] => {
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

/** The dialect caps a call id at 64 characters; a call is a tape address
 * (the decode law spells it sha256:<64 hex>), so the bare digest IS the
 * address inside the cap for a lone call — still minted by our own tape,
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
  const standing = context.system.map((held) => textOfParts(held)).filter((held) => held !== "")
  if (standing.length > 0) out.push({ role: "system", content: standing.join("\n\n") })

  // the standing bundle: the assistant message's calls, attached to the
  // wire the moment its FIRST pair arrives, each later pair consuming
  // its own slot by `at`; the sight its results carry rides once, after
  // the last pair — the dialect admits no other role between the pairs
  let pending: { at: number; calls: readonly { tool: string; args: Json }[]; served: number; sight: Json[] } | undefined
  // THE LIVE REGION — sight is derived, never a flag: bytes unfold only
  // behind the last assistant message, for the results of the bundle
  // this completion continues and the inputs it answers. Everything
  // older spells its address and carries nothing — a video answered
  // three turns ago rides no further request (the legacy's law: after
  // the next assistant settles, a read returns to compact form); `load`
  // the address to look again.
  const live = context.messages.reduce<number>((at, message, index) => (isJsonRecord(message) && message["role"] === "assistant" ? index : at), -1)
  for (const [index, message] of context.messages.entries()) {
    if (!isJsonRecord(message)) continue
    const eyes = index > live ? vision : undefined
    const role = message["role"]
    if (role === "user") {
      out.push({ role: "user", content: userContent(message["content"] ?? null, eyes) })
      pending = undefined
    } else if (role === "assistant") {
      const text = textOfParts(message["content"] ?? null)
      out.push({ role: "assistant", content: text === "" ? null : text })
      const lone = message["call"]
      const bundle = message["calls"]
      const calls = Array.isArray(bundle)
        ? (bundle.filter(isJsonRecord) as { tool: string; args: Json }[])
        : isJsonRecord(lone)
          ? [lone as { tool: string; args: Json }]
          : []
      pending = calls.length === 0 ? undefined : { at: out.length - 1, calls, served: 0, sight: [] }
    } else if (role === "result") {
      const call = typeof message["call"] === "string" ? message["call"] : ""
      const text = textOfParts(message["content"] ?? null)
      const sight = sightOf(message["content"] ?? null, eyes)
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
        out.push({ role: "tool", tool_call_id: wireCallId(call, slot, bundled), content: text })
        pending.sight.push(...sight)
        if (pending.served >= pending.calls.length) {
          if (pending.sight.length > 0) out.push({ role: "user", content: pending.sight })
          pending = undefined
        }
      } else {
        // the window begins mid-pair: delivered information, not a wire pair
        out.push({ role: "user", content: sight.length === 0 ? text : [{ type: "text", text }, ...sight] })
        pending = undefined
      }
    }
  }
  return out
}


/** The trap table's wire projection, narrowed by the mask — the
 * machine instructions and the seated user tools ride the same law. */
export const wireTools = (mask?: readonly Name[], extra: readonly ToolWire[] = []): readonly Json[] =>
  [...Object.entries(INSTRUCTION_WIRE).map(([name, held]) => ({ name, ...held })), ...extra]
    .filter((held) => mask === undefined || mask.includes(held.name))
    .map((held) => ({ type: "function", function: { name: held.name, description: held.description, parameters: held.parameters } }) as unknown as Json)

/** Read a vendor completion into the canonical vocabulary. Every dialect
 * word dies here: finish reasons map to the tape's stop spellings, the
 * first tool call is the trap, arguments parse charitably. Vendor QUIRKS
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
    content.push({ kind: "text", text: message["content"] })
  }

  const spelledCalls = message["tool_calls"]
  if (Array.isArray(spelledCalls) && spelledCalls.length > 0) {
    // THE BUNDLE: every tool call the seat issued, in its own order —
    // one reads as the standing `call` grammar, several as `calls`
    const bundle = spelledCalls.map((held): Readonly<{ tool: string; args: Json }> => {
      const call = isJsonRecord(held) ? held : {}
      const fn = isJsonRecord(call["function"]) ? call["function"] : {}
      const spelled = typeof fn["name"] === "string" ? fn["name"] : ""
      const tool = spelled.replace(/^(functions?[./]|tools[./])/, "") // tools/<name> and <name> are the same tool
      let args: Json = null
      const raw = fn["arguments"]
      if (typeof raw === "string") {
        try {
          args = JSON.parse(raw) as Json
        } catch {
          args = raw // the services read charitably and teach on the fault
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
