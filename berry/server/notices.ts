import type { World } from "../world/world.ts"
import { Address } from "../memory/address.ts"
import { readEvent } from "../processor/record.ts"
import { Conversation } from "./conversation.ts"
import { isReply, type NoticesPage, type WireMessage, type WireNotice } from "./wire.ts"

/** The machine's name on a notice: what a person sees on their lock screen. */
export const NOTICE_TITLE = "Berry"
/** A page names at most this many replies; the person opens the app to read the rest. */
export const NOTICE_LIMIT = 8
/** How far back a page looks for the head a client last saw. */
const NOTICE_REACH = 256
const EXCERPT_CHARS = 160

/** Words the way a lock screen shows them: markdown removed, one line, bounded. */
export const excerpt = (text: string): string => {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>\n]{1,200}>/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~|[*_])(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/\bscreen:sha256:[0-9a-f]{64}\b/g, " ")
    .replace(/\bsha256:[0-9a-f]{64}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (plain.length <= EXCERPT_CHARS) return plain
  const cut = plain.slice(0, EXCERPT_CHARS)
  const word = cut.lastIndexOf(" ")
  return `${(word > EXCERPT_CHARS / 2 ? cut.slice(0, word) : cut).trimEnd()}…`
}

const mediaWords = (mediaTypes: readonly string[]): string => {
  if (mediaTypes.length > 1) return `Sent ${mediaTypes.length} attachments`
  const type = mediaTypes[0] ?? ""
  return type.startsWith("image/") ? "Sent a photo" : type.startsWith("video/") ? "Sent a video" : type.startsWith("audio/") ? "Sent an audio clip" : "Sent a file"
}

/** What a reply says on a notice, or nothing when the message shows nothing a person would read. */
export const noticeBody = (message: WireMessage): string | undefined => {
  if (message.role !== "assistant") return undefined
  const words = excerpt(message.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n"))
  if (words !== "") return words
  const media = [...message.content.flatMap(part => part.kind === "data" ? [part.mediaType] : []), ...(message.media ?? []).flatMap(part => part.kind === "data" ? [part.mediaType] : [])]
  if (media.length) return mediaWords(media)
  const files = message.files ?? []
  return files.length ? mediaWords(files.flatMap(part => part.kind === "data" ? [part.mediaType] : [])) : undefined
}

/** Replies the person has not seen: a projection of the root line after the head a client last saw
 * while attentive. Nothing is remembered here; two askers with the same head and the same `since`
 * receive the same notices with the same ids. */
export class Notices {
  readonly #world: Pick<World, "head" | "read">
  constructor(world: Pick<World, "head" | "read">) { this.#world = world }

  page(head: Address, since: Address | undefined, attended: boolean): NoticesPage {
    const reader = { get: (address: Address) => this.#world.read(address) }
    // Only a `since` on the current line names replies after it; a fresh or reset client starts from the head.
    const after = new Set<string>()
    let known = false
    if (since !== undefined) {
      let cursor: Address | undefined = head
      for (let steps = 0; cursor !== undefined && steps < NOTICE_REACH; steps++) {
        if (cursor.equals(since)) { known = true; break }
        after.add(cursor.toString())
        const event = readEvent(reader, cursor)
        if (event.kind === "origin") break
        cursor = "predecessor" in event ? event.predecessor : undefined
      }
    }
    const notices: WireNotice[] = []
    if (known && after.size) {
      for (const message of new Conversation(this.#world).page(head).messages) {
        if (!after.has(message.id) || !isReply(message)) continue
        const body = noticeBody(message)
        if (body === undefined) continue
        notices.push({ id: message.id, kind: "reply", ...(message.time === undefined ? {} : { time: message.time }), title: NOTICE_TITLE, body })
      }
    }
    return { head: head.toString(), attended, notices: notices.slice(-NOTICE_LIMIT) }
  }
}
