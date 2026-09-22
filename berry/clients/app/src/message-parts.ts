import { isReply, type WireMessage, type WirePart } from "../../../server/wire.ts"
import { readCards } from "../../../utils/cards.ts"
import { publishedFiles } from "../../../utils/markdown.ts"

/** Keep model text intact and restore display data that did not ride its media window. */
export const displayParts = (message: Pick<WireMessage, "content" | "media">): readonly WirePart[] => {
  const present = new Set(message.content.flatMap(part => part.kind === "data" ? [`${part.address}:${part.mediaType}`] : []))
  return [...message.content, ...(message.media ?? []).filter(part => {
    const key = `${part.address}:${part.mediaType}`
    if (present.has(key)) return false
    present.add(key)
    return true
  })]
}

/** Feed and document list expose the same publication, never every available tool result. */
export const messageAttachments = (message: Pick<WireMessage, "role" | "content" | "files" | "media"> & Readonly<{ source?: "machine"; working?: true }>): readonly Extract<WirePart, { kind: "data" }>[] => {
  if (message.role === "tool" || message.source === "machine" || message.working) return []
  const parts = displayParts(message)
  const native = parts.filter((part): part is Extract<WirePart, { kind: "data" }> => part.kind === "data")
  const candidates = [...message.files ?? [], ...native]
  const linked = message.role === "assistant" ? parts.flatMap(part => part.kind === "text" ? publishedFiles(part.text, candidates) : []) : []
  const shown = new Map<string, Extract<WirePart, { kind: "data" }>>()
  for (const file of [...linked, ...native]) {
    const prior = shown.get(file.address)
    const name = file.name ?? prior?.name
    shown.set(file.address, { ...prior, ...file, ...(name === undefined ? {} : { name }) })
  }
  return [...shown.values()]
}

/** A reply's words as Copy takes them: its Markdown source, which pastes as written and keeps a link as its URL where
 * the drawn page would lose it, with every card's fence left out, the card is no bubble. One section of a reply shown
 * as several bubbles (reply-sections.ts) copies by this same law, so a bubble's copy is what that bubble shows. */
export const replyWords = (text: string): string | undefined => {
  const words = readCards(text).flatMap(segment => segment.kind === "words" ? [segment.text] : []).join("\n\n").trim()
  return words === "" ? undefined : words
}

/** What Copy puts on the clipboard: the words the person reads in the message's bubbles, and nothing beside them.
 * Berry's reply is its words by `replyWords`, the whole of it here whatever bubbles it is shown as. A heard line is
 * its words. Attachments, chips, the machine's own lines and a step's note beside calls give nothing, and with nothing
 * to copy no menu is offered; in a call's transcript the note was said aloud and stands (`spoken`), by the law the
 * feed shows it by. */
export const copyText = (message: WireMessage, spoken = false): string | undefined => {
  if (message.session || message.recording || message.gap !== undefined || message.role === "tool") return undefined
  const texts = message.content.flatMap(part => part.kind === "text" ? [part.text] : [])
  const heard = message.origin?.via === "host:recordings" && "source" in message && message.source === "machine"
  if (!heard && "source" in message && message.source === "machine") return undefined
  if (message.role === "assistant" && !spoken && !isReply(message)) return undefined
  const words = message.role === "assistant" ? texts.flatMap(text => replyWords(text) ?? []).join("\n\n") : texts.join("\n")
  return words.trim() === "" ? undefined : words.trim()
}
