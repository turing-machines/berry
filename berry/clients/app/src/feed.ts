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
  | { kind: "card"; id: string; title: string; body: string; tone: "pending" | "ok" | "bad" }
  | Readonly<{ kind: "chip"; id: string; label: string }>

export const partText = (content: WireContent): string => {
  const out: string[] = []
  for (const part of content) {
    if (part.kind === "text") out.push(part.text)
    else if (part.kind === "json") out.push(JSON.stringify(part.value, null, 1))
    else out.push(part.block)
  }
  return out.join("\n")
}

const faultOf = (content: WireContent): string | undefined => {
  for (const part of content) {
    if (part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value)) {
      const code = (part.value as { readonly [key: string]: unknown })["fault"]
      if (typeof code === "string") return code
    }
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
          const value = part.value
          const carried =
            typeof value === "object" && value !== null && !Array.isArray(value)
              ? (value as { readonly [key: string]: unknown })["attachments"]
              : undefined
          if (typeof carried === "object" && carried !== null && !Array.isArray(carried)) {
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
      const text = partText(completion.content)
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
        if (text !== "") out.push({ kind: "bubble", id: block.id, side: "assistant", text })
      } else {
        out.push({ kind: "bubble", id: block.id, side: "assistant", text, warn: completion.stop })
      }
    } else if (body.kind === "result") {
      const card = cards.get(body.call)
      const answer = partText(body.content)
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
