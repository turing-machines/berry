import type { TracePage, WireContent } from "../../../server/wire.ts"
import type { MediaRef } from "./api.ts"
import { recordOf } from "./record.ts"

/**
 * The feed: a fold of the trace into rows. A trap output and its result
 * collapse into ONE card, paired by the result's own call address — the
 * machine's topology, no counters. Pending rows are the server's queue.
 */

/** One stretch of a bubble: words, or a file standing exactly where the
 * message put it — the markdown law: an image renders IN the flow, at
 * the place its reference stood, never detached beside the text. */
export type BubbleSegment =
  | Readonly<{ kind: "text"; text: string }>
  | (Readonly<{ kind: "media" }> & MediaRef)

export type FeedItem =
  | Readonly<{
      kind: "bubble"
      id: string
      side: "user" | "assistant"
      segments: readonly BubbleSegment[]
      pending?: boolean
      warn?: string
      /** Another machine's word: the name its leading { peer } writes —
       * the client captions the bubble, the way the model reads who spoke. */
      from?: string
      /** The moment the message was spoken, by its sender's clock — the
       * leading { at } (RFC 3339); a caption, never prose. */
      at?: string
    }>
  | { kind: "card"; id: string; title: string; body: string; tone: "pending" | "ok" | "bad" }
  /** `busy` draws the spinner beside the label — the activity in flight. */
  | Readonly<{ kind: "chip"; id: string; label: string; busy?: boolean }>
  /** The typographic break between two of the machine's answers that
   * stand with nothing between them — the assistant's words are the
   * document, flat on the ground, so two answers in a row would read as
   * one; a dinkus keeps them two. */
  | Readonly<{ kind: "divider"; id: string }>

/** A json part as prose, one statement: the value pretty-printed narrow. */
const proseOfJson = (value: unknown): string => JSON.stringify(value, null, 1)

/** The record reader, the client's twin of the tape's: the FIRST json
 * part of a content when its value is a record, or nothing. */
const recordOfContent = (content: WireContent): Readonly<{ [key: string]: unknown }> | undefined => {
  const part = content.find((held) => held.kind === "json")
  return part?.kind === "json" ? recordOf(part.value) : undefined
}

/** A machine's name for the eye: the algorithm and the first hex of the
 * key — enough to tell two peers apart, never the whole 72 characters. */
export const shortName = (name: string): string => (name.length > 24 ? `${name.slice(0, 20)}…` : name)

/** A content's words alone: text speaks, json writes itself, a block
 * part says nothing here — the card is work chrome, and a result's
 * typed parts draw only where the model's own document writes them. */
const wordsOf = (content: WireContent): string =>
  content
    .flatMap((part) => (part.kind === "text" ? [part.text] : part.kind === "json" ? [proseOfJson(part.value)] : []))
    .join("\n")

/** Markdown image or link over an address or a `disk/…` path, or a
 * bare address — the notations a text-only wire can put a picture into
 * prose with; the bracket text rides as the drawn file's name. */
const PROSE_MEDIA = /!?\[([^\]]*)\]\((sha256:[0-9a-f]{64}|disk\/[^)\s]+)\)|sha256:[0-9a-f]{64}/g

/** The tolerant read of model-written references (Postel at the
 * client): the model's wire is text-only, so its one statement of a
 * picture IS the reference — one in assistant prose becomes a media
 * segment AT ITS OWN PLACE in the flow, the way markdown renders (a
 * live model wrote ![](sha256:…) mid-sentence and the picture hung
 * detached beside the text). An ADDRESS draws when the page serves it —
 * as a descriptor's own id OR as its payload key (the file's content
 * hash, so the address a program's sha256sum prints resolves to the
 * loaded frame it names); unserved, it stays prose — no typed edge
 * promises its payload. A PATH in markdown draws unconditionally: it
 * names the stored file the /file endpoint serves as it is now (a live
 * model wrote ![frame](disk/workspace/frame_01.png) and the paths
 * were true — the mechanism grew onto the prior's road). */
const proseSegments = (text: string, served: ReadonlyMap<string, string>): readonly BubbleSegment[] => {
  const out: BubbleSegment[] = []
  const pushText = (piece: string): void => {
    const held = piece.replace(/^\n+|\n+$/g, "")
    if (held !== "") out.push({ kind: "text", text: held })
  }
  let at = 0
  for (const match of text.matchAll(PROSE_MEDIA)) {
    const target = match[2] ?? match[0]
    const block = target.startsWith("disk/") ? target : served.get(target)
    if (block === undefined) continue
    pushText(text.slice(at, match.index))
    const written = match[1]
    const name = written !== undefined && written !== "" ? written : target.startsWith("disk/") ? target.split("/").pop() : undefined
    out.push({ kind: "media", block, ...(name === undefined ? {} : { name }) })
    at = match.index + match[0].length
  }
  pushText(text.slice(at))
  return out
}

/** A content's segments in source order: prose splits around its drawn
 * addresses, a typed block part IS a media segment where it stands. */
const segmentsOf = (content: WireContent, served: ReadonlyMap<string, string>): readonly BubbleSegment[] => {
  const out: BubbleSegment[] = []
  for (const part of content) {
    if (part.kind === "text") out.push(...proseSegments(part.text, served))
    else if (part.kind === "json") out.push({ kind: "text", text: proseOfJson(part.value) })
    else if (!out.some((held) => held.kind === "media" && held.block === part.block)) out.push({ kind: "media", block: part.block })
  }
  return out
}

const faultOf = (content: WireContent): string | undefined => {
  for (const part of content) {
    if (part.kind !== "json") continue
    const code = recordOf(part.value)?.["fault"]
    if (typeof code === "string") return code
  }
  return undefined
}

export const buildFeed = (page: TracePage): readonly FeedItem[] => {
  const queued = new Set(page.queue)
  // what the page serves: descriptors some typed part on the trace
  // carries — the prose tolerance draws these and only these, reachable
  // by the descriptor's id or by its payload key (the content hash a
  // program can compute for itself)
  const served = new Map<string, string>()
  for (const held of page.descriptors) {
    served.set(held.id, held.id)
    if (held.body.kind === "bytes") served.set(held.body.blob, held.id)
  }
  const out: FeedItem[] = []
  const cards = new Map<string, FeedItem & { kind: "card" }>()

  for (const block of page.trace) {
    const body = block.body
    if (body.kind === "input") {
      // words in the bubble, referenced blocks as its gallery; the json
      // part carrying { attachments } is the names' ride, not prose
      const words: string[] = []
      const blocks: string[] = []
      let names: Readonly<{ [address: string]: string }> = {}
      let from: string | undefined
      let at: string | undefined
      for (const part of body.content) {
        if (part.kind === "text") words.push(part.text)
        else if (part.kind === "json") {
          // the message's leading record: the names' ride, the sender, the
          // moment — a gallery or a caption, never prose; whatever else
          // the record carries (a program's { process, stream }) is prose
          const record = recordOf(part.value)
          if (record === undefined) {
            words.push(proseOfJson(part.value))
            continue
          }
          const { attachments, peer: sender, inReplyTo: _inReplyTo, at: when, ...rest } = record
          const held = recordOf(attachments)
          if (held !== undefined) names = { ...names, ...(held as { readonly [address: string]: string }) }
          if (typeof sender === "string" && from === undefined) from = sender
          if (typeof when === "string" && at === undefined) at = when
          if (Object.keys(rest).length > 0) words.push(proseOfJson(rest))
        } else blocks.push(part.block)
      }
      const segments: BubbleSegment[] = [
        ...(words.length === 0 ? [] : [{ kind: "text" as const, text: words.join("\n") }]),
        ...blocks.map((held) => ({ kind: "media" as const, block: held, ...(names[held] === undefined ? {} : { name: names[held] }) })),
      ]
      out.push({ kind: "bubble", id: block.id, side: "user", segments, pending: queued.has(block.id), ...(from === undefined ? {} : { from }), ...(at === undefined ? {} : { at }) })
    } else if (body.kind === "output" && body.completion.stop === "policy" && block.provenance === "world") {
      // the machine's own act on the chain: a turn a peer woke idled
      // and its words returned to that peer (the return program)
      const replied = recordOfContent(body.completion.content)?.["replied"]
      const names = Array.isArray(replied) ? replied.map((held) => recordOf(held)?.["to"]).filter((held): held is string => typeof held === "string") : []
      out.push({ kind: "chip", id: block.id, label: `returned to ${names.map(shortName).join(", ")}` })
    } else if (body.kind === "output") {
      const completion = body.completion
      const segments = segmentsOf(completion.content, served)
      if (completion.stop === "trap") {
        if (segments.length > 0) out.push({ kind: "bubble", id: `${block.id}-said`, side: "assistant", segments })
        // one card per SLOT of the bundle (arity one is a one-slot
        // bundle); each result routes to its own card by `at`
        const bundle = completion.calls ?? (completion.call === undefined ? [] : [completion.call])
        const slots = bundle.length === 0 ? [undefined] : bundle
        slots.forEach((held, at) => {
          const card: FeedItem & { kind: "card" } = {
            kind: "card",
            id: `${block.id}#${at}`,
            title: held?.tool ?? "trap",
            body: held === undefined ? "" : JSON.stringify(held.args, null, 1),
            tone: "pending",
          }
          cards.set(card.id, card)
          out.push(card)
        })
      } else if (completion.stop === "halt") {
        if (segments.length > 0) out.push({ kind: "bubble", id: block.id, side: "assistant", segments })
      } else {
        out.push({ kind: "bubble", id: block.id, side: "assistant", segments, warn: completion.stop })
      }
    } else if (body.kind === "result") {
      const card = cards.get(`${body.call}#${body.at ?? 0}`)
      // a result's typed parts stay OFF the card: the card is work
      // chrome, and SHOWING is the model's deliberate act in the
      // document — a loaded frame once drew twice, on the card and in
      // the answer that wrote it
      const answer = wordsOf(body.content)
      const fault = faultOf(body.content)
      if (card !== undefined) {
        card.tone = fault === undefined ? "ok" : "bad"
        card.body = card.body === "" ? answer : `${card.body}\n→ ${answer}`
      } else {
        out.push({ kind: "chip", id: block.id, label: fault === undefined ? "result" : `result · ${fault}` })
      }
    }
  }
  // the document's breaks: an answer that follows an answer with nothing
  // between (no word of the world, no card) takes a dinkus before it
  const separated: FeedItem[] = []
  for (const item of out) {
    const prior = separated[separated.length - 1]
    if (item.kind === "bubble" && item.side === "assistant" && prior?.kind === "bubble" && prior.side === "assistant") {
      separated.push({ kind: "divider", id: `${item.id}-before` })
    }
    separated.push(item)
  }
  return separated
}
