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
