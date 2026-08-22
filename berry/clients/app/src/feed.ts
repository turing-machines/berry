import type { TracePage, WireContent } from "../../../server/wire.ts"
import { callsOf } from "../../../server/wire.ts"
import type { MediaRef } from "./api.ts"
import { recordOf } from "./record.ts"

/**
 * The feed: a fold of the trace into rows. A calling output and its result
 * collapse into ONE card, paired by the result's own call address — the
 * machine's topology, no counters. Pending rows are the server's queue.
 */

/** One stretch of a bubble: words, or a file standing exactly where the
 * message put it — the markdown law: an image renders IN the flow, at
 * the place its reference stood, never detached beside the text. */
export type BubbleSegment =
  | Readonly<{ kind: "text"; text: string }>
  | (Readonly<{ kind: "media" }> & MediaRef)
  /** A bracketed notation with a canonical typed target. */
  | Readonly<{ kind: "address"; address: string; notation: string }>

/** Every item carries the context it ran under — the view filter's key
 * (the spawn call's address, or "base"), folded from the page's
 * boundaries: MVC's law, many views over the one feed. */
export type FeedItem =
  | Readonly<{
      kind: "bubble"
      id: string
      context: string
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
  | { kind: "card"; id: string; context: string; title: string; body: string; tone: "pending" | "ok" | "bad" }
  /** `busy` draws the spinner beside the label — the activity in flight. */
  | Readonly<{
      kind: "chip"
      id: string
      context: string
      label: string
      busy?: boolean
      /** A context HANDLE: the seam where this context was entered — the
       * collapsed document folds the whole stretch behind this chip
       * (NLS's collapse, the debugger's step-over), and a tap opens the
       * context's own pane. `key` is the entered context, `target` the
       * model's own word for it. */
      enter?: Readonly<{ key: string; target: string }>
      /** The seam where a context's stretch ended (its return) — the key
       * of the context that idled; folds into its handle in the
       * collapsed document. */
      exit?: string
    }>
  /** The typographic break between two of the machine's answers that
   * stand with nothing between them — the assistant's words are the
   * document, flat on the ground, so two answers in a row would read as
   * one; a dinkus keeps them two. */
  | Readonly<{ kind: "divider"; id: string; context: string }>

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

/** A content's words: text speaks, json writes itself, a block part
 * writes its HANDLE — the name the machine answered (a stored note's, a
 * loaded record's), never the thing: the card is work chrome, and a
 * result's typed parts draw only where the model's own document writes
 * them. */
const handleOf = (address: string): string => `#${address.replace(/^sha256:/, "").slice(0, 12)}`
const wordsOf = (content: WireContent): string =>
  content.map((part) => (part.kind === "text" ? part.text : part.kind === "json" ? proseOfJson(part.value) : handleOf(part.block))).join("\n")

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
/** The address notations the model writes: the window's HANDLE `#<12 hex>`
 * (the machine's own spelling of a visible record), the bracketed short
 * address of the earlier vocabulary, and a full `sha256:` address. Any of
 * them draws as a link when a typed part of the same record names the
 * target — the edge is the promise, the notation only points. */
const BRACKETED_ADDRESS = /\[((?:sha256:)?[0-9a-fA-F]{8,64})\]|#([0-9a-f]{12}(?:[0-9a-f]{52})?)\b/g
const ADDRESS_COLUMN_ECHO = /^\[#?[0-9a-fA-F]{12}\](?:\r?\n|[ \t])?/
const withoutAddressColumnEcho = (text: string): string => text.replace(ADDRESS_COLUMN_ECHO, "")

const targetOfNotation = (notation: string, typedTargets: readonly string[]): string | undefined => {
  const digest = notation.replace(/^sha256:/i, "").toLowerCase()
  const matches = typedTargets.filter((address) => address.replace(/^sha256:/, "").toLowerCase().startsWith(digest))
  return matches.length === 1 ? matches[0] : undefined
}

const textSegments = (text: string, served: ReadonlyMap<string, string>, typedTargets: readonly string[]): readonly BubbleSegment[] => {
  const out: BubbleSegment[] = []
  const pushText = (piece: string): void => {
    const held = piece.replace(/^\n+|\n+$/g, "")
    if (held === "") return
    let at = 0
    for (const match of held.matchAll(BRACKETED_ADDRESS)) {
      const before = held.slice(at, match.index)
      const written = ((match[1] ?? match[2]) as string).toLowerCase()
      const address = targetOfNotation(written, typedTargets)
      if (address === undefined) continue
      if (before !== "") out.push({ kind: "text", text: before })
      out.push({ kind: "address", address, notation: match[1] === undefined ? `#${written}` : written })
      at = match.index + match[0].length
    }
    const tail = held.slice(at)
    if (tail !== "") out.push({ kind: "text", text: tail })
  }
  const normalized = withoutAddressColumnEcho(text)
  let at = 0
  for (const match of normalized.matchAll(PROSE_MEDIA)) {
    const target = match[2] ?? match[0]
    const block = target.startsWith("disk/") ? target : served.get(target)
    if (block === undefined) continue
    pushText(normalized.slice(at, match.index))
    const written = match[1]
    const name = written !== undefined && written !== "" ? written : target.startsWith("disk/") ? target.split("/").pop() : undefined
    out.push({ kind: "media", block, ...(name === undefined ? {} : { name }) })
    at = match.index + match[0].length
  }
  pushText(normalized.slice(at))
  return out
}

/** An OUTPUT's segments in source order: prose splits around its drawn
 * addresses, a served typed part IS a media segment where it stands. The
 * record's other block parts are its provenance edges — the names its
 * words and calls designated, already written where they were designated
 * — so they draw only where the words cite them (a link over the written
 * handle), never as a row of chips after the text. */
const segmentsOf = (content: WireContent, served: ReadonlyMap<string, string>): readonly BubbleSegment[] => {
  const out: BubbleSegment[] = []
  const typedTargets = [...new Set(content.flatMap((part) => (part.kind === "block" ? [part.block] : [])))]
  const drawn = new Set<string>()
  for (const part of content) {
    if (part.kind === "text") out.push(...textSegments(part.text, served, typedTargets))
    else if (part.kind === "json") out.push({ kind: "text", text: proseOfJson(part.value) })
    else {
      const media = served.get(part.block)
      if (media !== undefined && !drawn.has(media)) {
        drawn.add(media)
        out.push({ kind: "media", block: media })
      }
    }
  }
  return out
}

/** The refusal a result leads with: a world tool's `{ fault }` or the
 * processor's trap-record `{ error }` — one reading, the card turns bad. */
const faultOf = (content: WireContent): string | undefined => {
  for (const part of content) {
    if (part.kind !== "json") continue
    const record = recordOf(part.value)
    const code = record?.["fault"] ?? record?.["error"]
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
  for (const held of page.descriptors) served.set(held.id, held.id)
  const out: FeedItem[] = []
  const cards = new Map<string, FeedItem & { kind: "card" }>()
  // context boundaries (the OS/360 console's job name, drawn at the
  // boundary): a switch card remembers the model's own word for its
  // target — a clean pair folds the card into a chip, a faulted switch
  // stays a card
  const entering = new Map<string, string>()
  // the attribution (§13 boundaries): the context every item ran under —
  // a result boundary speaks for the blocks after it, an input boundary
  // from its own block on
  const boundaries = page.boundaries ?? {}
  const keyOf = (entered: Readonly<{ spawn?: string }>): string => entered.spawn ?? "base"
  let current = "base"
  // THE TAG WINS (§13, the dispatcher): a record wearing a spawn tag — or
  // a result answering a tagged call — belongs to that parallel thread,
  // wherever it interleaved; the seam attribution below speaks only for
  // the untagged stream, and a tagged block never moves its state
  const byId = new Map(page.trace.map((held) => [held.id, held]))
  const tagOf = (held: (typeof page.trace)[number]): string | undefined => {
    const body = held.body as { spawn?: string; kind?: string; call?: string }
    if (typeof body.spawn === "string") return body.spawn
    if (body.kind !== "result" || typeof body.call !== "string") return undefined
    const call = byId.get(body.call)?.body as { spawn?: string } | undefined
    return typeof call?.spawn === "string" ? call.spawn : undefined
  }

  for (const block of page.trace) {
    const body = block.body
    const tagged = tagOf(block)
    let context = tagged ?? current
    if (body.kind === "input") {
      const prior = current
      const entered = boundaries[block.id]
      if (entered !== undefined) current = keyOf(entered) // the return's input is the restored context's own
      context = tagged ?? current // an input boundary speaks from its own block on
      // the return program's word is chrome, never the document: its
      // excerpt duplicates the guest's own bubble above and its json is
      // the monitor's ride — one chip marks the boundary back; `exit`
      // names the context that idled, so the collapsed document folds
      // the chip into that context's handle
      const record = recordOfContent(body.content)
      if (block.provenance === "monitor" && typeof record?.["returned"] === "string") {
        // `exit` names the context that ended: an attached return says so
        // itself; a transfer return exits the seam's prior stream
        const ended = typeof record["attached"] === "string" ? (record["attached"] as string) : prior
        out.push({ kind: "chip", id: block.id, context, label: "context returned", exit: ended, ...(queued.has(block.id) ? { busy: true } : {}) })
        continue
      }
      // the operator's post is chrome too: one chip names the act — the
      // note itself rides the successor image and delivers at switch-in
      if (block.provenance === "world") {
        const record = recordOfContent(body.content)
        const posted = record?.["posted"]
        if (typeof posted === "string" && typeof record?.["process"] === "string") {
          out.push({
            kind: "chip",
            id: block.id,
            context,
            label: `mail → ${page.names[posted] ?? shortName(posted)}`,
            ...(queued.has(block.id) ? { busy: true } : {}),
          })
          continue
        }
      }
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
      out.push({ kind: "bubble", id: block.id, context, side: "user", segments, pending: queued.has(block.id), ...(from === undefined ? {} : { from }), ...(at === undefined ? {} : { at }) })
    } else if (body.kind === "output" && body.completion.stop === "policy" && block.provenance === "world") {
      // the machine's own act on the chain: a turn a peer woke idled
      // and its words returned to that peer (the return program)
      const replied = recordOfContent(body.completion.content)?.["replied"]
      const names = Array.isArray(replied) ? replied.map((held) => recordOf(held)?.["to"]).filter((held): held is string => typeof held === "string") : []
      out.push({ kind: "chip", id: block.id, context, label: `returned to ${names.map(shortName).join(", ")}` })
    } else if (body.kind === "output") {
      const completion = body.completion
      const segments = segmentsOf(completion.content, served)
      const bundle = callsOf(completion)
      if (bundle.length > 0) {
        // a turn that asks: its words, then one card per SLOT of the bundle
        // (arity one is a one-slot bundle); each result routes to its own card by `at`
        if (segments.length > 0) out.push({ kind: "bubble", id: `${block.id}-said`, context, side: "assistant", segments })
        bundle.forEach((held, at) => {
          const card: FeedItem & { kind: "card" } = {
            kind: "card",
            id: `${block.id}#${at}`,
            context,
            title: held.tool,
            body: JSON.stringify(held.args, null, 1),
            tone: "pending",
          }
          cards.set(card.id, card)
          if (held.tool === "switch" || held.tool === "attach") {
            const args = recordOf(held.args)
            const target = args?.["system"] ?? args?.["to"]
            entering.set(card.id, typeof target === "string" ? target : "")
          }
          out.push(card)
        })
      } else if (completion.stop === "halt") {
        if (segments.length > 0) out.push({ kind: "bubble", id: block.id, context, side: "assistant", segments })
      } else {
        out.push({ kind: "bubble", id: block.id, context, side: "assistant", segments, warn: completion.stop })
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
        // the boundary chip: everything until the matching return or the
        // next boundary runs under the entered context; the pair itself
        // is the seam, so the chip keeps the caller's attribution
        const target = entering.get(card.id)
        if (target !== undefined && fault === undefined) {
          const record = recordOfContent(body.content)
          const switched = record?.["switched"]
          const attached = record?.["attached"]
          const label = target !== "" ? target : typeof switched === "string" ? shortName(switched) : "context"
          const held = out.indexOf(card)
          const entered = boundaries[block.id]
          if (held >= 0) {
            // the transfer's seam chip (→) or the parallel thread's
            // handle (∥) — the attach names its thread itself, no seam
            out[held] =
              typeof attached === "string"
                ? { kind: "chip", id: card.id, context: card.context, label: `context ∥ ${label}`, enter: { key: attached, target: label } }
                : {
                    kind: "chip",
                    id: card.id,
                    context: card.context,
                    label: `context → ${label}`,
                    ...(entered === undefined ? {} : { enter: { key: keyOf(entered), target: label } }),
                  }
          }
        }
      } else {
        // a result with no card to land on — the answer to a turn that asked nothing (a trap-record answering an
        // empty turn, a refused stop), or a pair whose call stands outside the page — is a card of its own: its
        // refusal as the title, its words as the body; a bare label would hide what the machine said
        out.push({ kind: "card", id: block.id, context, title: fault ?? "result", body: answer, tone: fault === undefined ? "ok" : "bad" })
      }
      const entered = boundaries[block.id]
      if (entered !== undefined) current = keyOf(entered) // a result boundary speaks for the blocks after it
    }
  }
  // the document's breaks: an answer that follows an answer with nothing
  // between (no word of the world, no card) takes a dinkus before it
  const separated: FeedItem[] = []
  for (const item of out) {
    const prior = separated[separated.length - 1]
    if (item.kind === "bubble" && item.side === "assistant" && prior?.kind === "bubble" && prior.side === "assistant") {
      separated.push({ kind: "divider", id: `${item.id}-before`, context: item.context })
    }
    separated.push(item)
  }
  return separated
}

/**
 * THE COLLAPSED DOCUMENT — one context's thread, the call tree's reading
 * of the one chain (NLS's collapse, 1968; the debugger's step-over; the
 * era's threads): the context's own items stand, a child's whole stretch
 * folds behind its handle — the entering seam, rewritten with the
 * summary (the record count off the attribution, the state and mail off
 * the table, the spinner when the child holds the machine and it runs)
 * — and the child's return seam folds into the same handle. A return
 * seam whose context IS this view's own stays (an unattributed page
 * keeps its flat reading). Presentation, never the truth: the flat
 * record in tape order stands one toggle away.
 */
export const collapsedFeed = (
  feed: readonly FeedItem[],
  key: string,
  processes: readonly Readonly<{ spawn?: string; state: string; mail: number }>[],
  busy: boolean,
): readonly FeedItem[] =>
  feed.flatMap((item): readonly FeedItem[] => {
    if (item.context !== key) return []
    if (item.kind !== "chip") return [item]
    if (item.exit !== undefined && item.exit !== key) return [] // folds into its handle
    if (item.enter === undefined) return [item]
    const child = item.enter.key
    const count = feed.filter((held) => held.context === child).length
    const row = processes.find((held) => (held.spawn ?? "base") === child)
    const running = row?.state === "current"
    const label = [
      item.enter.target,
      `${count} record${count === 1 ? "" : "s"}`,
      ...(row === undefined ? [] : [row.state]),
      ...(row !== undefined && row.mail > 0 ? [`mail ${row.mail}`] : []),
    ].join(" · ")
    return [{ ...item, label, ...(running && busy ? { busy: true } : {}) }]
  })
