import type { Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Completion, Name } from "../tape/block.ts"
import type { Bytes } from "../tape/bytes.ts"
import type { BlockReader } from "../processor/fold.ts"
import type { Context } from "../processor/compile.ts"
import type { ToolWire } from "../processor/instructions.ts"

/**
 * The chat dialect (§4), transport-free: the one translation between the
 * canonical vocabulary and the chat-completions wire — vendor spellings die
 * here and the machine never sees them. The trap table projects as wire
 * tools, narrowed by the mask (§5). Calls pair with results by the
 * machine's own topology: the wire call id IS the trap output's tape
 * address. Vendor adapters (openai, openrouter) carry this dialect over
 * their own official libraries.
 */

/** The wire projection of the machine instructions. One entry per trap
 * table row — a drift between the two tables is pinned by a witness. */
export const INSTRUCTION_WIRE: Readonly<{ [tool: string]: Readonly<{ description: string; parameters: Json }> }> = {
  bind: {
    description:
      "Bind a name to a block address; value null unbinds. Reserved names system/model/after/tools configure the machine. The recorded result IS the effect.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "the name to bind" },
        value: {
          // an untyped slot invites husks: a live seat wrapped the mask
          // array in {"item": [...]} until the shape was declared
          anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }, { type: "null" }],
          description: "a sha256:… address, a standing name, an array of instruction names (for tools), or null to unbind",
        },
      },
      required: ["name"],
    },
  },
  load: {
    description:
      "Read a named or addressed block's content into this result. A path walks tree manifests: disk/system.md loads that leaf. Applies nothing, restores nothing.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "a standing name, a register (system), a sha256:… address, or a path like disk/system.md" } },
      required: ["name"],
    },
  },
  close: {
    description:
      "End this trace with a terminal, forever. The tape stays readable but takes no more input. Say your final words in this same turn — the closing turn's words are the trace's last word, and a silent close reports nothing.",
    parameters: { type: "object", properties: {} },
  },
}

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

/** A user message's wire content. Without vision — or without any image
 * standing — the plain string it always was: the wire (and its cache
 * prefix) never moves for text. With vision, an image descriptor's block
 * part becomes the dialect's image part; a descriptor whose payload's
 * key died spells its address instead — the skeleton readable to the
 * blind and the sighted alike. */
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
    if (isJsonRecord(part) && part["kind"] === "block" && typeof part["block"] === "string") {
      const held = vision.read(part["block"] as never)
      if (held !== undefined && held.body.kind === "bytes") {
        const body = held.body
        const row = MEDIA_PARTS.find((media) => body.mediaType.startsWith(media.prefix) && vision.reads.includes(media.modality))
        if (row !== undefined && vision.bytes.has(body.blob)) {
          flush()
          const url = `data:${body.mediaType};base64,${Buffer.from(vision.bytes.read(body.blob)).toString("base64")}`
          out.push({ type: row.type, [row.key]: { url } })
          saw = true
          continue
        }
      }
    }
    const word = spellPart(part)
    if (word !== undefined) words.push(word)
  }
  if (!saw) return spelled
  flush()
  return out as unknown as Json
}

type WireMessage = { [key: string]: Json }

/** The dialect caps a call id at 64 characters; a call is a tape address
 * (the decode law spells it sha256:<64 hex>), so the bare digest IS the
 * address inside the cap — still minted by our own tape, never by the wire. */
const wireCallId = (call: string): string => call.slice("sha256:".length)

/** Render the canonical context onto the wire. A trap output and its result
 * always ride the trace in the same breath (§3 pairing law), so pairing is
 * positional: the result's call — the trap output's tape address — becomes
 * the wire call id on both sides. A result whose trap fell outside the
 * window (the after cursor cut it) renders as delivered information. */
export const wireMessages = (context: Context, vision?: Vision): readonly WireMessage[] => {
  const out: WireMessage[] = []
  const standing = context.system.map((held) => textOfParts(held)).filter((held) => held !== "")
  if (standing.length > 0) out.push({ role: "system", content: standing.join("\n\n") })

  let pending: { at: number; call: Readonly<{ tool: string; args: Json }> } | undefined
  for (const message of context.messages) {
    if (!isJsonRecord(message)) continue
    const role = message["role"]
    if (role === "user") {
      out.push({ role: "user", content: userContent(message["content"] ?? null, vision) })
    } else if (role === "assistant") {
      const text = textOfParts(message["content"] ?? null)
      out.push({ role: "assistant", content: text === "" ? null : text })
      const call = message["call"]
      pending = isJsonRecord(call) ? { at: out.length - 1, call: call as { tool: string; args: Json } } : undefined
    } else if (role === "result") {
      const call = typeof message["call"] === "string" ? message["call"] : ""
      const text = textOfParts(message["content"] ?? null)
      if (pending !== undefined && call !== "") {
        const assistant = out[pending.at] as WireMessage
        const id = wireCallId(call)
        assistant["tool_calls"] = [
          {
            id,
            type: "function",
            function: { name: pending.call.tool, arguments: JSON.stringify(pending.call.args ?? {}) },
          },
        ]
        out.push({ role: "tool", tool_call_id: id, content: text })
      } else {
        out.push({ role: "user", content: text }) // the window begins mid-pair: delivered information, not a wire pair
      }
      pending = undefined
    }
  }
  return out
}


/** The trap table's wire projection, narrowed by the mask — the
 * machine instructions and the seated user tools ride the same law. */
export const wireTools = (mask?: readonly Name[], extra: readonly ToolWire[] = []): readonly Json[] =>
  [
    ...Object.entries(INSTRUCTION_WIRE).map(([name, held]) => ({ name, description: held.description, parameters: held.parameters as unknown })),
    ...extra,
  ]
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

  const calls = message["tool_calls"]
  if (Array.isArray(calls) && calls.length > 0) {
    const first = calls[0]
    const call = isJsonRecord(first) ? first : {}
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
    return { stop: "trap", content, call: { tool, args } }
  }

  const reason = held["finish_reason"]
  const stop = reason === "length" ? "watchdog" : reason === "content_filter" ? "policy" : "halt"
  return { stop, content }
}
