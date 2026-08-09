import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"

/**
 * WHAT ONE PROVIDER CHUNK CARRIES AS THE MODEL'S WORDS.
 *
 * The whole path from the wire to the record is: this reader, the streaming
 * scrub beside it, and the fold. There was briefly more — a ledger counting
 * what came in against what went out, an adapter copy the fold checked
 * itself against, a repair that put a missing prefix back. Five agreeing
 * accounts, and a live tape still settled a greeting with its first word
 * gone: every layer only re-derived what the previous one said, so they
 * agreed with each other and the truth was unfalsifiable. What actually
 * named the wire was one trace line printing the raw chunk. The evidence is
 * the log and the tape; a third account that can only agree is not a check.
 *
 * TOTAL over the shapes a provider reaches for, because a shape we do not
 * read is a shape we drop with nothing anywhere the poorer: a string is
 * text, an array contributes the text of its parts, a lone part object is
 * one such part written without its array. The carrier is `delta` while a
 * stream streams and `message` from a provider that answers a stream with a
 * whole one — a chunk that reads as empty if only the first is looked for.
 */
export const carrierOf = (choice: unknown): { [k: string]: unknown } | undefined => {
  if (!isJsonObject(choice as JsonValue)) return undefined
  const object = choice as { [k: string]: unknown }
  const carrier = object["delta"] ?? object["message"]
  return isJsonObject(carrier as JsonValue) ? (carrier as { [k: string]: unknown }) : undefined
}

export const contentText = (content: unknown): string => {
  if (typeof content === "string") return content
  const textOf = (part: unknown): string => {
    if (typeof part === "string") return part
    if (!isJsonObject(part as JsonValue)) return ""
    const value = (part as { [k: string]: JsonValue })["text"]
    return typeof value === "string" ? value : ""
  }
  if (Array.isArray(content)) return content.map(textOf).join("")
  if (isJsonObject(content as JsonValue)) return textOf(content)
  return ""
}

/**
 * The reasoning channel, under every spelling providers publish it as:
 * `reasoning` / `reasoning_content` as a string or `{text}`, and
 * `reasoning_details` as a list of `{text}` parts — the one shape a live
 * trace showed riding ALONE would have read as silence: no thinking phase,
 * no counter, and a stream of pure reasoning never meeting its wall. It
 * never becomes content: the machine reports thinking and stores nothing.
 *
 * The plain spellings have ONE reader, shared with the carry assembler —
 * a spelling added here reaches both, so the aliveness channel and the
 * continuation carry cannot go blind to a provider separately.
 */
export const plainReasoningText = (delta: Readonly<{ [k: string]: unknown }>): string | undefined => {
  for (const key of ["reasoning", "reasoning_content", "thinking"]) {
    const value = delta[key]
    if (typeof value === "string" && value.length > 0) return value
    if (isJsonObject(value as JsonValue)) {
      const inner = (value as { [k: string]: JsonValue })["text"]
      if (typeof inner === "string" && inner.length > 0) return inner
    }
  }
  return undefined
}

export const reasoningText = (delta: Readonly<{ [k: string]: unknown }>): string | undefined => {
  const plain = plainReasoningText(delta)
  if (plain !== undefined) return plain
  const details = delta["reasoning_details"]
  if (Array.isArray(details)) {
    const joined = details
      .map((part) => (isJsonObject(part as JsonValue) && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join("")
    if (joined.length > 0) return joined
  }
  return undefined
}
