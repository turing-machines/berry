import type { TracePage, WireBlock, WireContent } from "../../../server/wire.ts"

/**
 * The feed: a fold of the trace into rows. A trap output and its result
 * collapse into ONE card, paired by the result's own call address — the
 * machine's topology, no counters. Pending rows are the server's queue.
 */

/** A referenced attachment: the descriptor's address plus the name the
 * input's json part gave it (the descriptor itself never carries one). */
export type AttachmentRef = Readonly<{ block: string; name?: string }>

export type FeedItem =
  | Readonly<{ kind: "bubble"; id: string; side: "user" | "assistant"; text: string; pending?: boolean; warn?: string; attachments?: readonly AttachmentRef[] }>
  | { kind: "card"; id: string; title: string; body: string; tone: "pending" | "ok" | "bad"; attachments?: readonly AttachmentRef[] }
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
      const attachments = blocks.map((held) => ({ block: held, ...(names[held] === undefined ? {} : { name: names[held] }) }))
      out.push({
        kind: "bubble",
        id: block.id,
        side: "user",
        text: words.join("\n"),
        pending: queued.has(block.id),
        ...(attachments.length === 0 ? {} : { attachments }),
      })
    } else if (body.kind === "output") {
      const completion = body.completion
      const { text, attachments } = splitParts(completion.content)
      if (completion.stop === "trap") {
        if (text !== "") out.push({ kind: "bubble", id: `${block.id}-said`, side: "assistant", text })
        const card: FeedItem & { kind: "card" } = {
          kind: "card",
          id: block.id,
          title: completion.call?.tool ?? "trap",
          body: completion.call === undefined ? "" : JSON.stringify(completion.call.args, null, 1),
          tone: "pending",
        }
        cards.set(block.id, card)
        out.push(card)
      } else if (completion.stop === "halt") {
        if (text !== "" || attachments.length > 0) {
          out.push({ kind: "bubble", id: block.id, side: "assistant", text, ...(attachments.length === 0 ? {} : { attachments }) })
        }
      } else {
        out.push({ kind: "bubble", id: block.id, side: "assistant", text, warn: completion.stop, ...(attachments.length === 0 ? {} : { attachments }) })
      }
    } else if (body.kind === "result") {
      const card = cards.get(body.call)
      const { text: answer, attachments } = splitParts(body.content)
      const fault = faultOf(body.content)
      if (card !== undefined) {
        card.tone = fault === undefined ? "ok" : "bad"
        card.body = card.body === "" ? answer : `${card.body}\n→ ${answer}`
        if (attachments.length > 0) card.attachments = [...(card.attachments ?? []), ...attachments]
      } else {
        out.push({ kind: "chip", id: block.id, label: fault === undefined ? "result" : `result · ${fault}` })
      }
    }
  }
  return out
}
