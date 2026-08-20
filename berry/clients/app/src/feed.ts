import type { TracePage, WireBlock, WireContent } from "../../../server/wire.ts"

/**
 * The feed: a fold of the trace into rows. A trap output and its result
 * collapse into ONE card, paired by the result's own call address — the
 * machine's topology, no counters. Pending rows are the server's queue.
 */

/** A referenced attachment: the descriptor's address plus the name the
 * input's json part gave it (the descriptor itself never carries one). */
export type AttachmentRef = Readonly<{ block: string; name?: string }>

/** One stretch of a bubble: words, or a file standing exactly where the
 * message put it — the markdown law: an image renders IN the flow, at
 * the place its reference stood, never detached beside the text. */
export type BubbleSegment =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "media"; block: string; name?: string }>

export type FeedItem =
  | Readonly<{ kind: "bubble"; id: string; side: "user" | "assistant"; segments: readonly BubbleSegment[]; pending?: boolean; warn?: string }>
  | { kind: "card"; id: string; title: string; body: string; tone: "pending" | "ok" | "bad" }
  | Readonly<{ kind: "chip"; id: string; label: string }>

/** One reading of content for the glass: words as text, block parts as
 * attachment refs — a typed part DRAWS wherever it stands on the trace
 * (a live result carried a screenshot no bubble could show as prose). */
const splitParts = (content: WireContent): Readonly<{ text: string; attachments: readonly AttachmentRef[] }> => {
  const words: string[] = []
  const attachments: AttachmentRef[] = []
  for (const part of content) {
    if (part.kind === "text") words.push(part.text)
    else if (part.kind === "json") words.push(JSON.stringify(part.value, null, 1))
    else attachments.push({ block: part.block })
  }
  return { text: words.join("\n"), attachments }
}

/** Markdown image or link over an address or a `disk/…` path, or a
 * bare address — the spellings a text-only wire can put a picture into
 * prose with; the bracket text rides as the drawn file's name. */
const PROSE_MEDIA = /!?\[([^\]]*)\]\((sha256:[0-9a-f]{64}|disk\/[^)\s]+)\)|sha256:[0-9a-f]{64}/g

/** The charitable read of model-spelled references (Postel at the
 * glass): the model's wire is text-only, so its one spelling of a
 * picture IS the reference — one in assistant prose becomes a media
 * segment AT ITS OWN PLACE in the flow, the way markdown renders (a
 * live seat wrote ![](sha256:…) mid-sentence and the picture hung
 * detached beside the text). An ADDRESS draws when the page serves it —
 * as a descriptor's own id OR as its payload key (the file's content
 * hash, so the address a program's sha256sum prints resolves to the
 * loaded frame it names); unserved, it stays prose — no typed edge
 * promises its payload. A PATH in markdown draws unconditionally: it
 * names the standing file the /file door serves as it is now (a live
 * seat spelled ![frame](disk/workspace/frame_01.png) and the paths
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
    const spelled = match[1]
    const name = spelled !== undefined && spelled !== "" ? spelled : target.startsWith("disk/") ? target.split("/").pop() : undefined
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
    else if (part.kind === "json") out.push({ kind: "text", text: JSON.stringify(part.value, null, 1) })
    else if (!out.some((held) => held.kind === "media" && held.block === part.block)) out.push({ kind: "media", block: part.block })
  }
  return out
}

/** The json-record test at the glass, spelled once — the wire wall keeps
 * the tape's own spelling out of the bundle. */
const recordOf = (value: unknown): Readonly<{ [key: string]: unknown }> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { readonly [key: string]: unknown }) : undefined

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
  // carries — the prose charity draws these and only these, reachable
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
      for (const part of body.content) {
        if (part.kind === "text") words.push(part.text)
        else if (part.kind === "json") {
          const carried = recordOf(recordOf(part.value)?.["attachments"])
          if (carried !== undefined) {
            names = { ...names, ...(carried as { readonly [address: string]: string }) }
          } else {
            words.push(JSON.stringify(part.value, null, 1))
          }
        } else blocks.push(part.block)
      }
      const segments: BubbleSegment[] = [
        ...(words.length === 0 ? [] : [{ kind: "text" as const, text: words.join("\n") }]),
        ...blocks.map((held) => ({ kind: "media" as const, block: held, ...(names[held] === undefined ? {} : { name: names[held] }) })),
      ]
      out.push({ kind: "bubble", id: block.id, side: "user", segments, pending: queued.has(block.id) })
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
      // the answer that spelled it
      const { text: answer } = splitParts(body.content)
      const fault = faultOf(body.content)
      if (card !== undefined) {
        card.tone = fault === undefined ? "ok" : "bad"
        card.body = card.body === "" ? answer : `${card.body}\n→ ${answer}`
      } else {
        out.push({ kind: "chip", id: block.id, label: fault === undefined ? "result" : `result · ${fault}` })
      }
    }
  }
  return out
}
