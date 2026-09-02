import type { FrameRow, TracePage, WireBlock, WireContent } from "../../../server/wire.ts"
import { mediaEssence, wireCalls } from "../../../server/wire.ts"
import type { MediaRef } from "./api.ts"
import type { AddressPiece } from "./address.ts"
import { notationsOf, piecesOf, quoteCaption, spell, targetOf } from "./address.ts"
import { resultBindings } from "./bindings.ts"
import { recordOf } from "./record.ts"
import type { ChoiceSpec, FormSpec, UiAnswers, ViewKey } from "./ui-spec.ts"
import { foldAnswers, readUi, readUiLive, viewActOf } from "./ui-spec.ts"

/**
 * The feed: a fold of the trace into rows. A calling output and its result
 * collapse into ONE card, paired by the result's own call address — the
 * machine's topology, no counters. Pending rows are the server's queue.
 */

/** One stretch of a bubble: words, or a graph value standing exactly where
 * the message put it. Markdown image and link syntax select the presentation;
 * the target still comes only from an authenticated typed edge. */
export type BubbleSegment =
  | (Readonly<{ kind: "media" }> & MediaRef)
  /** words, or an address notation with a canonical typed target (address.ts: the glass's one reader) */
  | AddressPiece
  /** a ```ui fence lifted into a live control at its place (ui-spec.ts:
   * the glass's one reading); `view` is its act identity — absent on the
   * transient, whose control is inert by construction. `answers` is the
   * fold of the acts landed for the control, never client state. */
  | Readonly<{ kind: "ui"; view?: ViewKey; spec: ChoiceSpec | FormSpec; answers: UiAnswers }>

/** Every item carries the context it ran under — the view filter's key.
 * A scalar call is its frame Block; one slot of a recorded bundle is the
 * durable pair (request, at). Frame entries retain that pair and let the fold
 * join their child stretches without a client-side branch table. */
export type FeedItem =
  | Readonly<{
      kind: "bubble"
      id: string
      context: string
      side: "user" | "assistant"
      segments: readonly BubbleSegment[]
      /** A call's argument is projected at the child's entry seam. It is
       * owned by the call record, never another memory record. */
      seam?: "argument"
      pending?: boolean
      warn?: string
      /** Another machine's word: the name its leading { peer } writes —
       * the client captions the bubble, the way the model reads who spoke. */
      from?: string
      /** The moment the message was spoken, by its sender's clock — the
       * leading { at } (RFC 3339); a caption, never prose. */
      at?: string
    }>
  /** A process event draws COLLAPSED, the way a tool card does: the
   * envelope (process, event kind, bytes) is chrome in the title, the
   * output is a capped mono preview, and consecutive events of one
   * process coalesce into one card with a count — a full-screen TUI
   * repainting every second cannot flood the document. */
  | Readonly<{
      kind: "process"
      id: string
      context: string
      segments: readonly BubbleSegment[]
      pending?: boolean
      /** the event's envelope — the collapsed card's title facts */
      meta?: Readonly<{ process: string; event: string; bytes?: number }>
      /** the coalesced run: how many events this card stands for */
      fold?: Readonly<{ events: number; bytes: number }>
    }>
  /** A successful result's declared presentable values. This is the
   * attachment default; an explicit placement in assistant prose owns the
   * same value instead, so one graph value never draws twice. */
  | Readonly<{
      kind: "attachments"
      id: string
      context: string
      refs: readonly MediaRef[]
    }>
  | {
      kind: "card"
      id: string
      context: string
      title: string
      body: string
      tone: "pending" | "ok" | "bad"
      /** A FRAME HANDLE: the card of a closed call. `key` is its stable
       * scalar-frame or bundle-slot context; `frame` is the processor-minted
       * frame-entry Block and therefore the branch's displayed identity once it
       * stands. `target` is the same frame when present, otherwise the system
       * operand during the instant before the frame entry exists. */
      enter?: Readonly<{ key: string; target: string; frame?: string }>
    }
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
  /** WORK CHROME AS ONE DISCLOSURE LINE: consecutive tool cards and
   * process cards of one context fold into a single quiet row that
   * opens and closes on a tap — whether one record arrived or many.
   * Presentation only; every piece stays whole inside. */
  | Readonly<{ kind: "work"; id: string; context: string; pieces: readonly WorkPiece[] }>

export type WorkPiece = Extract<FeedItem, { kind: "card" | "process" }>

/** A json part as prose, one statement: the value pretty-printed narrow. */
const proseOfJson = (value: unknown): string => JSON.stringify(value, null, 1)

/** Presentation-only control stripping for process output: ANSI CSI/OSC
 * sequences, lone escapes and carriage returns leave the view (the
 * record keeps every byte); blank runs collapse so a repainting TUI
 * reads as text, not as cursor arithmetic. */
const CONTROL = /\u001b\[[0-9;?]*[ -\/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\^_]|\r/g
const stripControl = (text: string): string => text.replace(CONTROL, "").replace(/\n{3,}/g, "\n\n").trim()

/** A content's words: text speaks, json writes itself, a block part
 * writes its HANDLE — the name the machine answered (a stored note's, a
 * loaded record's), never the thing: the card is work chrome, and a
 * result's typed parts draw only where the model's own document writes
 * them. */
const wordsOf = (content: WireContent): string =>
  content.map((part) => (part.kind === "text" ? part.text : part.kind === "json" ? proseOfJson(part.value) : part.kind === "quote" ? part.text : spell(part.block))).join("\n")

/** CommonMark's two inline resource forms. `!` selects image presentation;
 * an ordinary link selects a generic attachment. The optional historical
 * `payload ` prefix is only tolerated in old immutable records. */
const PROSE_PLACEMENT = /(!?)\[([^\]]*)\]\((?:payload\s+)?([^()\s]+)\)/g

type Names = ReadonlyMap<string, readonly string[]>

/** THE PLACEMENT LAW of the glass, markdown's own: a PICTURE — the `!`
 * form over an image — stands where its reference stood, the way every
 * markdown reader draws it (Postel at the client: the model's wire is
 * text-only, so its one statement of a picture IS the reference). Any
 * other placement — a file, a document, a link — reads in the prose as
 * the name the model wrote, linked to the value it names, and the value
 * draws in the message's one GALLERY under the words: each value once, in
 * the order the words LAST named it, so an enumeration standing right
 * above the gallery is mirrored exactly. A value drawn in place never
 * draws again below. A tile in the middle of a sentence once broke "files
 * beside: X, Y, Z" into three chips and four scraps of text. An
 * ADDRESS is a placement when the page serves it — as a descriptor's own
 * id OR as its payload key (the file's content hash, so the address an
 * outside command's sha256sum prints resolves to the loaded frame it
 * names); unserved, it stays prose — no typed edge promises its payload. */
const textSegments = (
  text: string,
  served: ReadonlyMap<string, string>,
  images: ReadonlySet<string>,
  typedTargets: readonly string[],
  names: Names,
  gallery: Placements,
): readonly BubbleSegment[] => {
  const out: BubbleSegment[] = []
  // a placement replaces exactly its own characters: the whitespace around
  // it is the document's — the blank line before a heading, the space
  // between two words — and stays where it stood (stripping every cut
  // once glued "built the chart." to the heading that followed a picture)
  const words = text.replace(/^\n+|\n+$/g, "")
  const pushText = (piece: string): void => {
    if (piece !== "") out.push(...piecesOf(piece, typedTargets))
  }
  let at = 0
  for (const match of words.matchAll(PROSE_PLACEMENT)) {
    const writtenTarget = match[3] ?? match[0]
    const named = (names.get(writtenTarget) ?? []).filter((candidate) => typedTargets.includes(candidate))
    const notation = [...notationsOf(writtenTarget)][0]
    const target = named.length === 1
      ? named[0]
      : notation === undefined ? undefined : targetOf(notation.digest, typedTargets)
    const block = target === undefined ? undefined : served.get(target)
    const image = match[1] === "!"
    if (block === undefined || (image && !images.has(block))) continue
    pushText(words.slice(at, match.index))
    const written = plainName(match[2] ?? "")
    const name = written === "" ? undefined : written
    if (image && gallery.draw(block)) out.push({ kind: "media", block, ...(name === undefined ? {} : { name }) })
    else {
      out.push({ kind: "address", address: block, notation: block.slice(7, 19), ...(name === undefined ? {} : { label: name }) })
      gallery.place(block, name)
    }
    at = match.index + match[0].length
  }
  pushText(words.slice(at))
  return out
}

/** A written name read as words: the inline marks the model wrote around
 * it — a code span, emphasis — are formatting, never the name (a tile and
 * its link once wore literal backticks). */
const plainName = (written: string): string =>
  written
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/~~(.+?)~~/g, "$1")
    .trim()

/** A message's gallery: the values its words and typed parts place, each
 * once, in the order of their last placement, under the last name the
 * words gave them — minus every value a picture already drew in place. */
class Placements {
  readonly #placed = new Map<string, { name?: string; last: number }>()
  readonly #drawn = new Set<string>()
  #count = 0

  /** A picture drawn where its reference stood: true the first time, so the
   * caller draws it there; afterwards the value is drawn and no tile, in
   * place or below, repeats it. */
  draw(block: string): boolean {
    if (this.#drawn.has(block)) return false
    this.#drawn.add(block)
    return true
  }

  place(block: string, name?: string): void {
    this.#count += 1
    const held = this.#placed.get(block)
    if (held === undefined) this.#placed.set(block, { last: this.#count, ...(name === undefined ? {} : { name }) })
    else {
      held.last = this.#count
      if (name !== undefined) held.name = name
    }
  }

  segments(): readonly BubbleSegment[] {
    return [...this.#placed]
      .filter(([block]) => !this.#drawn.has(block))
      .sort(([, left], [, right]) => left.last - right.last)
      .map(([block, held]) => ({ kind: "media", block, ...(held.name === undefined ? {} : { name: held.name }) }))
  }
}


/** An OUTPUT's segments with its ```ui fences lifted: the words around a
 * fence keep the placement and address laws (a served typed part joins
 * the message's gallery under the words; the record's other block parts
 * are provenance edges and draw only where the words cite them), a readable control fence
 * becomes a live control AT ITS PLACE carrying its act identity and the
 * fold of its landed answers, and a surface fence becomes the naming
 * fact stated in words — the address links exactly when the output's own
 * typed edge proves it (the designation law). Slots count physical
 * fences across the message's text parts, so identity never shifts. */
const liftedSegments = (
  content: WireContent,
  served: ReadonlyMap<string, string>,
  images: ReadonlySet<string>,
  names: Names,
  parents: readonly string[],
  source: string,
  answersOf: (slot: number) => UiAnswers,
): readonly BubbleSegment[] => {
  const out: BubbleSegment[] = []
  const typedTargets = typedTargetsOf(content, parents)
  const gallery = new Placements()
  let slot = 0
  for (const part of content) {
    if (part.kind === "text") {
      const reading = readUi(part.text, slot)
      slot += reading.fences
      for (const segment of reading.segments) {
        if (segment.kind === "words") out.push(...textSegments(segment.text, served, images, typedTargets, names, gallery))
        else if (segment.kind === "control") out.push({ kind: "ui", view: { source, slot: segment.slot }, spec: segment.spec, answers: answersOf(segment.slot) })
        else if (segment.spec.from === null) out.push(...piecesOf(`surface ${segment.spec.name} · cleared`, typedTargets))
        else {
          // the designation law: a declaration only the record's own typed
          // edges prove becomes the naming fact; an unprovable one stays
          // the code it is — the honest degrade, never a silent no-op
          const notation = [...notationsOf(segment.spec.from)][0]
          const target = notation === undefined ? undefined : targetOf(notation.digest, typedTargets)
          if (target === undefined) out.push({ kind: "text", text: segment.raw })
          else out.push(...piecesOf(`surface ${segment.spec.name} · ${segment.spec.from}`, typedTargets))
        }
      }
    } else if (part.kind === "json") out.push({ kind: "text", text: proseOfJson(part.value) })
    else if (part.kind === "quote") {
      // a quote draws its text in place and its source's word beside it —
      // the typed edge the address links through
      out.push(...textSegments(part.text, served, images, typedTargets, names, gallery))
      out.push(...piecesOf(quoteCaption(part), typedTargets))
    } else {
      const media = served.get(part.block)
      if (media !== undefined) gallery.place(media)
    }
  }
  return [...out, ...gallery.segments()]
}

/** THE SURFACE FOLD: presentation is naming — the latest ```ui surface
 * declaration per {context, name} decides the name's present face, a
 * re-declaration swaps it in place, null takes it down. The eye holds
 * the key, never the block: every projection re-derives the face from
 * the trace, so a reload shows the present face and a revision replaces
 * it without client state. `from` resolves only through the declaring
 * output's own typed edges — an unresolved designation grants nothing. */
type SurfaceFace = Readonly<{
  context: string
  name: string
  /** the present face — the resolved canonical address; absent when the
   * latest declaration took the name down */
  face?: string
  /** the declaring output and its fence slot — the raise identity */
  output: string
  slot: number
}>

export const surfaceKey = (context: string, name: string): string => `${context}\u0000${name}`

/** THE ONE SPELLING of a closed call's context key: the call record and
 * its slot — arity one included. */
export const contextKeyOf = (call: string, at: number): string => `${call}#${at}`

type FrameEntry = Readonly<{ call: string; at: number }>

/** Read the public spelling only after the server has authenticated the
 * address as a frame. Model content is never authority for topology. */
const frameEntrySyntaxOf = (block: WireBlock): FrameEntry | undefined => {
  if (block.provenance !== "processor" || block.body.kind !== "output") return undefined
  const completion = block.body.completion
  if (completion.stop !== "halt" || completion.call?.tool !== "call" || completion.calls !== undefined || completion.content.length !== 1) return undefined
  const part = completion.content[0]
  if (part?.kind !== "json") return undefined
  const outer = recordOf(part.value)
  if (outer === undefined || Object.keys(outer).length !== 1) return undefined
  const fork = recordOf(outer["fork"])
  if (fork === undefined || Object.keys(fork).length !== 2) return undefined
  const call = fork["call"]
  const at = fork["at"]
  if (typeof call !== "string" || !Number.isSafeInteger(at) || (at as number) < 0) return undefined
  return { call, at: at as number }
}

/** Frame rows are the server's authenticated frame forest. The Glass reads
 * the entry payload only at those addresses; a look-alike output has no
 * topological force. */
const frameEntriesOf = (page: TracePage): ReadonlyMap<string, FrameEntry> => {
  const blocks = new Map(page.trace.map((block) => [block.id, block]))
  const entries = new Map<string, FrameEntry>()
  for (const row of page.frames) {
    if (row.frame === undefined) continue
    const block = blocks.get(row.frame)
    if (block === undefined) throw new Error("frame row must name a trace block")
    const entry = frameEntrySyntaxOf(block)
    if (entry === undefined) throw new Error("frame row must name a frame entry")
    entries.set(block.id, entry)
  }
  return entries
}

/** Context is the graph fold itself, not the serialization order of its
 * records. A frame entry enters its authenticated call slot; every other
 * record inherits its primary parent's context. A missing parent is the
 * trace aperture's base boundary. */
const contextsOf = (page: TracePage, entries: ReadonlyMap<string, FrameEntry>): ReadonlyMap<string, string> => {
  const blocks = new Map(page.trace.map((block) => [block.id, block]))
  const contexts = new Map<string, string>()
  const visiting = new Set<string>()
  const contextOf = (id: string): string => {
    const known = contexts.get(id)
    if (known !== undefined) return known
    const block = blocks.get(id)
    if (block === undefined) return "base"
    if (visiting.has(id)) throw new Error("trace primary edges must form a DAG")
    visiting.add(id)
    const entry = entries.get(id)
    const lead = block.parents[0]
    const context = entry === undefined
      ? lead === undefined ? "base" : contextOf(lead)
      : contextKeyOf(entry.call, entry.at)
    visiting.delete(id)
    contexts.set(id, context)
    return context
  }
  for (const block of page.trace) contextOf(block.id)
  return contexts
}

export const foldSurfaces = (page: TracePage): readonly SurfaceFace[] => {
  const entries = frameEntriesOf(page)
  const contexts = contextsOf(page, entries)
  const faces = new Map<string, SurfaceFace>()
  for (const block of page.trace) {
    if (block.body.kind !== "output" || entries.has(block.id)) continue
    const content = block.body.completion.content
    const typedTargets = typedTargetsOf(content, block.parents)
    const context = contexts.get(block.id)
    if (context === undefined) throw new Error("trace block must have a context")
    let slot = 0
    for (const part of content) {
      if (part.kind !== "text") continue
      const reading = readUi(part.text, slot)
      slot += reading.fences
      for (const segment of reading.segments) {
        if (segment.kind !== "surface") continue
        const { name, from } = segment.spec
        if (from === null) {
          faces.set(surfaceKey(context, name), { context, name, output: block.id, slot: segment.slot })
          continue
        }
        const notation = [...notationsOf(from)][0]
        const target = notation === undefined ? undefined : targetOf(notation.digest, typedTargets)
        if (target === undefined) continue
        faces.set(surfaceKey(context, name), { context, name, face: target, output: block.id, slot: segment.slot })
      }
    }
  }
  return [...faces.values()]
}

/** The landed events of one control in trace order — the presented
 * page's bootstrap ride: a re-mounted page restores what its acts
 * recorded, without a byte of client state. */
export const viewEventsOf = (page: TracePage, view: ViewKey): readonly unknown[] =>
  page.trace.flatMap((block) => {
    if (block.body.kind !== "input") return []
    const act = viewActOf(block.body.content)
    return act !== undefined && act.report === "event" && act.source === view.source && act.slot === view.slot ? [act.value] : []
  })

/** THE DISCLOSURE FOLD (the eye's last pass): work chrome — a tool
 * card, a process card — becomes one collapsible line per consecutive
 * run in one context, single records included. A frame handle (a card
 * or chip that ENTERS a context) keeps its own row: its tap is
 * navigation, not disclosure. Words, galleries and dividers break a
 * run. Pure presentation over the same items — the truth stays whole
 * inside every piece. */
export const foldWork = (items: readonly FeedItem[]): readonly FeedItem[] => {
  const out: FeedItem[] = []
  for (const item of items) {
    const chrome = (item.kind === "card" && item.enter === undefined) || item.kind === "process"
    if (!chrome) {
      out.push(item)
      continue
    }
    const piece = item as WorkPiece
    const prior = out[out.length - 1]
    if (prior?.kind === "work" && prior.context === piece.context) {
      out[out.length - 1] = { ...prior, pieces: [...prior.pieces, piece] }
    } else {
      out.push({ kind: "work", id: `${piece.id}-work`, context: piece.context, pieces: [piece] })
    }
  }
  return out
}

/** The transient's reading (chat-pane's ghost): the streaming law — an
 * open fence stays unseen, a closed control lifts inert (no block yet,
 * no act road), a streaming surface declaration states nothing yet. */
export const transientSegments = (text: string): readonly BubbleSegment[] =>
  readUiLive(text).segments.flatMap((segment): readonly BubbleSegment[] => {
    if (segment.kind === "words") return [{ kind: "text", text: segment.text }]
    if (segment.kind === "control") return [{ kind: "ui", spec: segment.spec, answers: {} }]
    return []
  })

/** The record's typed designation set: its parents plus its own block
 * parts — the one relation every prose notation resolves against. */
const typedTargetsOf = (content: WireContent, parents: readonly string[]): readonly string[] =>
  [...new Set([...parents, ...content.flatMap((part) => (part.kind === "block" || part.kind === "quote" ? [part.block] : []))])]

/** THE DINKUS LAW, stated once: an answer that follows an answer of the
 * same frame with nothing between takes a divider; an existing divider
 * resets its frame's run. */
const separateAnswers = (items: readonly FeedItem[]): readonly FeedItem[] => {
  const out: FeedItem[] = []
  const last = new Map<string, FeedItem | undefined>()
  for (const item of items) {
    if (item.kind === "divider") {
      last.set(item.context, undefined)
      out.push(item)
      continue
    }
    const prior = last.get(item.context)
    if (item.kind === "bubble" && item.side === "assistant" && prior?.kind === "bubble" && prior.side === "assistant") {
      out.push({ kind: "divider", id: `${item.id}-before`, context: item.context })
    }
    out.push(item)
    last.set(item.context, item)
  }
  return out
}

/** One result grammar (memory/block.ts, THE OK BIT): `ok: false` is the
 * refusal bit — the act did not happen — and its nested code labels the
 * fault; an observed status (an exit code, an HTTP status, a wall that
 * passed) is data and never a fault. Old immutable records may carry a
 * leading string `error` or `fault` and remain readable. */
const faultOf = (content: WireContent): string | undefined => {
  for (const part of content) {
    if (part.kind !== "json") continue
    const record = recordOf(part.value)
    if (record === undefined) continue
    const error = record["error"]
    const code = recordOf(error)?.["code"]
    if (record["ok"] === false) return typeof code === "string" ? code : typeof error === "string" ? error : "error"
    const legacy = record["fault"] ?? error
    if (typeof legacy === "string") return legacy
  }
  return undefined
}

/** The observed status a receipt reports as data — the words the label
 * carries beside the tool's name; absent when the act ended plainly. Only
 * the leading receipt speaks; a process event's own fields stay its own. */
const statusOf = (content: WireContent): string | undefined => {
  const receipt = content.find((part) => part.kind === "json")
  const record = receipt?.kind === "json" ? recordOf(receipt.value) : undefined
  if (record === undefined) return undefined
  if (typeof record["signal"] === "string") return `signal ${record["signal"]}`
  if (typeof record["exitCode"] === "number" && record["exitCode"] !== 0) return `exit ${record["exitCode"]}`
  if (typeof record["status"] === "number" && record["status"] >= 400) return `http ${record["status"]}`
  if (typeof record["outcome"] === "string" && record["outcome"] !== "event") return record["outcome"]
  if (typeof record["terminal"] === "string" && record["terminal"] !== "exit") return record["terminal"]
  return undefined
}

/** A frame ADDRESS (the processor's frame entry) resolved to its
 * context key off the page — the server's frame rows name frames by
 * address, the glass keys every pane by context. */
export const frameKeyOf = (page: TracePage, frame: string): string => {
  const entry = frameEntriesOf(page).get(frame)
  if (entry === undefined) throw new Error("frame address must name a frame row")
  return contextKeyOf(entry.call, entry.at)
}

export const buildFeed = (page: TracePage): readonly FeedItem[] => {
  const queued = new Set(page.queue)
  const byId = new Map(page.trace.map((held) => [held.id, held]))
  const entries = frameEntriesOf(page)
  const returnedFrameOf = (content: WireContent): string | undefined => {
    const heads = content.flatMap((part) => part.kind === "block" ? [part.block] : [])
    if (heads.length !== 1) return undefined
    const seen = new Set<string>()
    let cursor: string | undefined = heads[0]
    while (cursor !== undefined) {
      if (seen.has(cursor)) throw new Error("returned child head lineage must be acyclic")
      seen.add(cursor)
      if (entries.has(cursor)) return cursor
      cursor = byId.get(cursor)?.parents[0]
    }
    return undefined
  }
  // what the page serves: presentable values a direct typed edge on the
  // trace designates — prose draws these and only these
  const served = new Map<string, string>()
  for (const held of page.descriptors) served.set(held.id, held.id)
  const images = new Set(page.descriptors.flatMap((held) =>
    held.body.kind === "bytes" && mediaEssence(held.body.mediaType).startsWith("image/") ? [held.id] : []))
  /** A result is a transport envelope. Explicit media placement may name
   * that receipt, but only its unique carried value can inhabit one media
   * slot; plural transport has no scalar projection. */
  const carriedValue = (address: string, seen = new Set<string>()): string | undefined => {
    const presentable = served.get(address)
    if (presentable !== undefined) return presentable
    if (seen.has(address)) return undefined
    seen.add(address)
    const block = byId.get(address)
    if (block?.body.kind !== "result") return undefined
    const carried = block.body.content.flatMap((part) => part.kind === "block" ? [part.block] : [])
    return carried.length === 1 ? carriedValue(carried[0] as string, seen) : undefined
  }
  for (const block of page.trace) {
    const value = carriedValue(block.id)
    if (value !== undefined) served.set(block.id, value)
  }
  const addName = (names: Map<string, string[]>, name: string, address: string): void => {
    const held = names.get(name) ?? []
    if (!held.includes(address)) held.push(address)
    names.set(name, held)
  }
  // Result-local bindings are already authenticated finite relations. Keeping
  // them in the trace projection lets a returned child head's Markdown retain
  // its exact file designation without consulting the mutable workspace. Only
  // causal ancestors contribute; a later result cannot rename an earlier
  // output. A direct output edge disambiguates repeated names at the point of
  // use. The current table supplies the standing namespace and other resolver
  // labels; only the output's own typed targets can turn any label into a draw.
  const stableNames = new Map<string, string[]>()
  for (const [name, address] of Object.entries(page.state.bindings)) {
    addName(stableNames, name, address)
  }
  const namesByOutput = new Map<string, Names>()
  const namesOf = (output: WireBlock): Names => {
    const known = namesByOutput.get(output.id)
    if (known !== undefined) return known
    const names = new Map([...stableNames].map(([name, addresses]) => [name, [...addresses]]))
    const seen = new Set<string>()
    const visit = (address: string): void => {
      if (seen.has(address)) return
      seen.add(address)
      const ancestor = byId.get(address)
      if (ancestor === undefined) return
      for (const parent of ancestor.parents) visit(parent)
      if (ancestor.body.kind !== "result") return
      for (const binding of resultBindings(ancestor.body.content)) addName(names, binding.name, binding.block)
    }
    for (const parent of output.parents) visit(parent)
    namesByOutput.set(output.id, names)
    return names
  }
  // THE ACT FOLD: a control's state is a fold of the acts landed for it
  // (never client state) — events in trace order keyed by the control's
  // {source, slot} identity; a fault reports, it does not answer.
  const viewEvents = new Map<string, unknown[]>()
  for (const block of page.trace) {
    if (block.body.kind !== "input") continue
    const act = viewActOf(block.body.content)
    if (act === undefined || act.report !== "event") continue
    const key = `${act.source}#${act.slot}`
    const held = viewEvents.get(key) ?? []
    held.push(act.value)
    viewEvents.set(key, held)
  }
  // An OUTPUT's segments are read once (liftedSegments): the placement
  // pre-pass and the bubble pass share one reading. Explicit output
  // placement wins over the result gallery: this pre-pass lets a later
  // final answer move an already landed value into its document without
  // leaving the default tile behind; before that answer commits, the same
  // pure fold still shows the result evidence immediately.
  const explicitlyPlaced = new Set<string>()
  const placementsByOutput = new Map<string, readonly MediaRef[]>()
  const segmentsByOutput = new Map<string, readonly BubbleSegment[]>()
  for (const block of page.trace) {
    if (block.body.kind !== "output" || entries.has(block.id)) continue
    const segments = liftedSegments(block.body.completion.content, served, images, namesOf(block), block.parents, block.id, (slot) =>
      foldAnswers(viewEvents.get(`${block.id}#${slot}`) ?? []))
    segmentsByOutput.set(block.id, segments)
    if (block.provenance !== "model") continue
    const placements: MediaRef[] = []
    for (const segment of segments) {
      if (segment.kind !== "media") continue
      explicitlyPlaced.add(segment.block)
      if (!placements.some((held) => held.block === segment.block)) placements.push({ block: segment.block, ...(segment.name === undefined ? {} : { name: segment.name }) })
    }
    if (placements.length > 0) placementsByOutput.set(block.id, placements)
  }
  const out: FeedItem[] = []
  const cards = new Map<string, FeedItem & { kind: "card" }>()
  const attached = new Set<string>()
  const contexts = contextsOf(page, entries)
  const frameByContext = new Map<string, string>()
  for (const [frame, entry] of entries) {
    const context = contextKeyOf(entry.call, entry.at)
    frameByContext.set(context, frame)
  }

  for (const block of page.trace) {
    const body = block.body
    const context = contexts.get(block.id)
    if (context === undefined) throw new Error("trace block must have a context")
    if (body.kind === "input") {
      // A landed act is work chrome, not conversation: the control it
      // answered already stands on its output, so the record draws as a
      // compact card — the event's fact, or the fault the frame reported.
      const act = viewActOf(body.content)
      if (act !== undefined) {
        out.push({
          kind: "card",
          id: block.id,
          context,
          title: act.report === "event" ? "view event" : "view fault",
          body: proseOfJson(act.value),
          tone: act.report === "event" ? "ok" : "bad",
        })
        continue
      }
      // A PROCESS EVENT is work chrome, not conversation: its envelope
      // becomes the collapsed card's title facts, its output a stripped
      // mono preview, its payload a gallery ref — never raw JSON prose.
      if (block.provenance === "process") {
        let meta: Readonly<{ process: string; event: string; bytes?: number }> | undefined
        const spoken: string[] = []
        const eventRefs: MediaRef[] = []
        for (const part of body.content) {
          if (part.kind === "text") spoken.push(stripControl(part.text))
          else if (part.kind === "quote") spoken.push(stripControl(part.text), quoteCaption(part))
          else if (part.kind === "json") {
            const record = recordOf(part.value)
            if (meta === undefined && record !== undefined && typeof record["process"] === "string" && typeof record["event"] === "string") {
              meta = { process: record["process"], event: record["event"], ...(typeof record["bytes"] === "number" ? { bytes: record["bytes"] } : {}) }
            } else spoken.push(proseOfJson(part.value))
          } else eventRefs.push({ block: part.block })
        }
        const text = spoken.join("\n").trim()
        out.push({
          kind: "process",
          id: block.id,
          context,
          segments: [
            ...(text === "" ? [] : [{ kind: "text" as const, text }]),
            ...eventRefs.map((held) => ({ kind: "media" as const, ...held })),
          ],
          ...(queued.has(block.id) ? { pending: true } : {}),
          ...(meta === undefined ? {} : { meta }),
        })
        continue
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
        else if (part.kind === "quote") words.push(part.text, quoteCaption(part))
        else if (part.kind === "json") {
          // the message's leading record: the names' ride, the sender, the
          // moment — a gallery or a caption, never prose; whatever else
          // the record carries is prose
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
    } else if (body.kind === "output") {
      // A frame entry is Processor provenance for one parent bundle slot. Its
      // call is already represented by that slot's card; drawing it again
      // gives one operation two handles and duplicates the entry argument.
      if (entries.has(block.id)) continue
      const completion = body.completion
      const segments = segmentsByOutput.get(block.id) ?? []
      const bundle = wireCalls(completion)
      if (bundle.length > 0) {
        // a turn that asks: its words, then one card per SLOT of the bundle
        // (arity one is a one-slot bundle); each result routes to its own card by `at`
        if (segments.length > 0) out.push({ kind: "bubble", id: `${block.id}-said`, context, side: "assistant", segments })
        bundle.forEach((held, at) => {
          // THE CLOSED CALL'S CARD IS THE FRAME'S HANDLE. The processor-minted
          // frame entry is the branch identity; the system is shared executable
          // content and cannot distinguish sibling calls. Before the entry
          // exists, the resolved system is the only truthful provisional
          // caption. Once it stands, every surface writes the frame address.
          const asked = held.tool === "call" ? recordOf(held.args)?.["system"] : undefined
          const system = typeof asked === "string" ? (targetOf(asked.replace(/^#/, "").replace(/^sha256:/, "").toLowerCase(), block.parents) ?? asked) : undefined
          const child = contextKeyOf(block.id, at)
          const frame = frameByContext.get(child)
          const card: FeedItem & { kind: "card" } = {
            kind: "card",
            id: child,
            context,
            title: held.tool,
            body: JSON.stringify(held.args, null, 1),
            tone: "pending",
            ...(held.tool === "call" ? { enter: { key: child, target: frame ?? (typeof system === "string" ? system : "call"), ...(frame === undefined ? {} : { frame }) } } : {}),
          }
          cards.set(card.id, card)
          out.push(card)
          // THE ENTRY SEAM: the closed call is both the caller's frame
          // handle and the owner of the child's argument. The model reads
          // `argument` in the system projection (§7); Glass draws that same
          // value through the bubble grammar, never as another memory Block.
          if (held.tool === "call") {
            const argument = recordOf(held.args)?.["argument"]
            if (argument !== undefined) {
              const text = typeof argument === "string" ? argument : proseOfJson(argument)
              out.push({
                kind: "bubble",
                id: `${child}-argument`,
                context: child,
                side: "user",
                segments: [{ kind: "text", text }],
                seam: "argument",
              })
            }
          }
        })
      } else if (completion.stop === "halt") {
        if (segments.length > 0) out.push({ kind: "bubble", id: block.id, context, side: "assistant", segments })
      } else {
        out.push({ kind: "bubble", id: block.id, context, side: "assistant", segments, warn: completion.stop })
      }
    } else if (body.kind === "result") {
      const card = body.call === undefined ? undefined : cards.get(contextKeyOf(body.call, body.at ?? 0))
      const answer = wordsOf(body.content)
      const fault = faultOf(body.content)
      const returnedFrame = body.call === undefined ? returnedFrameOf(body.content) : undefined
      const frameEntry = returnedFrame === undefined ? undefined : entries.get(returnedFrame)
      if (frameEntry !== undefined) {
        // A FRAME'S RETURN: the carried child head derives the frame. The chip
        // that launched the frame closes on it, and the return stands in the
        // chronology — the arrival that woke the caller.
        const chip = cards.get(contextKeyOf(frameEntry.call, frameEntry.at))
        if (chip !== undefined) {
          chip.tone = fault === undefined ? "ok" : "bad"
        }
        out.push({ kind: "card", id: block.id, context, title: fault ?? "returned", body: answer, tone: fault === undefined ? "ok" : "bad" })
        // The returned child output remains behind its frame handle, but an
        // attachment it explicitly names belongs at the return's chronological
        // position. This is a projection of the return's unique carried value,
        // not a copied child message or another graph record.
        if (fault === undefined) {
          const returned = body.content.flatMap((part) => part.kind === "block" ? [part.block] : [])
          const refs = returned.length === 1
            ? (placementsByOutput.get(returned[0] as string) ?? []).filter((ref) => {
                if (attached.has(ref.block)) return false
                attached.add(ref.block)
                return true
              })
            : []
          if (refs.length > 0) out.push({ kind: "attachments", id: `${block.id}-attachments`, context, refs })
        }
      } else if (card !== undefined) {
        const receipt = body.content.some((part) => {
          if (part.kind !== "block") return false
          const named = byId.get(part.block)
          return named !== undefined && entries.has(named.id)
        })
        if (receipt) {
          // THE RECEIPT: the slot answered at fork time — the launch stands,
          // the chip keeps its pending spin until the frame's RETURN closes it
          card.tone = fault === undefined ? "pending" : "bad"
        } else {
          card.tone = fault === undefined ? "ok" : "bad"
          const status = fault === undefined ? statusOf(body.content) : undefined
          if (status !== undefined) card.title = `${card.title} · ${status}`
          card.body = card.body === "" ? answer : `${card.body}\n→ ${answer}`
        }
      } else {
        // a result with no card to land on — the answer to a turn that asked nothing (a trap-record answering an
        // empty turn, a refused stop), or a pair whose call stands outside the page — is a card of its own: its
        // refusal as the title, its words as the body; a bare label would hide what the machine said
        out.push({ kind: "card", id: block.id, context, title: fault ?? "result", body: answer, tone: fault === undefined ? "ok" : "bad" })
      }
      // A declaration is the presentation contract: labels and trailing
      // typed edges form one exact relation. Only presentable values served
      // by this trace become evidence. Ordinary result edges (loaded memory,
      // executable programs, call returns) remain addresses, never files.
      if (fault === undefined) {
        const refs = resultBindings(body.content).flatMap(({ name, block: held }): readonly MediaRef[] => {
          const value = served.get(held)
          if (value === undefined || explicitlyPlaced.has(value) || attached.has(value)) return []
          attached.add(value)
          return [{ block: value, name }]
        })
        if (refs.length > 0) out.push({ kind: "attachments", id: `${block.id}-attachments`, context, refs })
      }
    }
  }
  // PENDING IS LIVE STATE, not the absence of a result forever. An
  // outside bundle can be open only at the trace tail (the tail is its
  // output or one of its ordered results). Once a later output stands,
  // an unanswered historical slot is a broken terminal, never activity.
  // A call card is different: its child stretch stands between request
  // and return and the frame stack owns that state.
  const tail = page.trace.at(-1)
  const open = tail?.body.kind === "output" ? tail.id : tail?.body.kind === "result" ? tail.body.call : undefined
  for (const card of cards.values()) {
    if (card.tone !== "pending" || card.enter !== undefined || card.id.startsWith(`${open ?? ""}#`)) continue
    card.tone = "bad"
    card.body = card.body === "" ? "missing result" : `${card.body}\n→ missing result`
  }
  // Consecutive attachment evidence is one gallery. Cards may stand between
  // results because each call remains independently inspectable; any words,
  // context change or other row is a structural boundary.
  const coalesced: FeedItem[] = []
  for (let at = 0; at < out.length; at += 1) {
    const item = out[at] as FeedItem
    if (item.kind !== "attachments") {
      coalesced.push(item)
      continue
    }
    const refs = [...item.refs]
    let end = at
    for (let ahead = at + 1; ahead < out.length; ahead += 1) {
      const candidate = out[ahead] as FeedItem
      if (candidate.context !== item.context) break
      if (candidate.kind === "attachments") {
        refs.push(...candidate.refs)
        end = ahead
        continue
      }
      if (candidate.kind === "card") continue
      break
    }
    for (let between = at + 1; between <= end; between += 1) {
      const candidate = out[between] as FeedItem
      if (candidate.kind === "card") coalesced.push(candidate)
    }
    coalesced.push(end === at ? item : { ...item, refs })
    at = end
  }
  // Consecutive events of ONE process are one collapsed card: the count
  // and byte sum ride the fold, the newest text is the preview, and the
  // distinct payloads keep one gallery slot each (identical frames share
  // a content address and therefore one tile). Any other row breaks the run.
  const folded: FeedItem[] = []
  for (const item of coalesced) {
    const prior = folded[folded.length - 1]
    if (
      item.kind !== "process" || item.meta === undefined
      || prior === undefined || prior.kind !== "process" || prior.meta === undefined
      || prior.context !== item.context || prior.meta.process !== item.meta.process
    ) {
      folded.push(item)
      continue
    }
    const media = [...prior.segments, ...item.segments].filter((held): held is Extract<BubbleSegment, { kind: "media" }> => held.kind === "media")
    const distinct = [...new Map(media.map((held) => [held.block, held])).values()].slice(-4)
    const preview = item.segments.findLast((held) => held.kind === "text")
      ?? prior.segments.findLast((held) => held.kind === "text")
    folded[folded.length - 1] = {
      kind: "process",
      id: prior.id,
      context: prior.context,
      segments: [...(preview === undefined ? [] : [preview]), ...distinct],
      ...(prior.pending === true || item.pending === true ? { pending: true } : {}),
      meta: item.meta,
      fold: {
        events: (prior.fold?.events ?? 1) + 1,
        bytes: (prior.fold?.bytes ?? prior.meta.bytes ?? 0) + (item.meta.bytes ?? 0),
      },
    }
  }
  return separateAnswers(folded)
}

/**
 * THE COLLAPSED DOCUMENT — one frame's thread, the call tree's reading
 * of the one lineage (NLS's collapse, 1968; the debugger's step-over):
 * the frame's own items stand, a child's whole stretch folds behind its
 * handle — the closed call's card, rewritten with the summary (the
 * child's record count, its state off the stack, the spinner while the
 * child holds the machine and it runs). Every child record, including its
 * terminal Block, stays behind that handle. The caller sees the value only at
 * the return card's actual place in its chronology; explicit attachments of
 * that returned Block project there too, without copying the child message.
 * Copying either beside the older handle would make it appear before the result
 * that delivered it. Raw closure order belongs to the Memory view, not to a
 * conversational chronology.
 */
export const collapsedFeed = (feed: readonly FeedItem[], key: string, frames: readonly FrameRow[], busy: boolean): readonly FeedItem[] => {
  const folded = feed.flatMap((item): readonly FeedItem[] => {
    if (item.context !== key) return []
    if (item.kind !== "card" || item.enter === undefined) return [item]
    const enter = item.enter
    const child = enter.key
    // The entry argument is projected in the child's context, but its memory
    // record is the call already represented by this handle.
    const count = feed.filter((held) => held.context === child && !(held.kind === "bubble" && held.seam === "argument")).length
    const row = frames.find((held) => held.frame === (enter.frame ?? child))
    const running = busy && (row?.state === "current" || (row === undefined && item.tone === "pending"))
    const summary = [`${count} record${count === 1 ? "" : "s"}`, ...(row === undefined ? [] : [row.state])].join(" · ")
    const chip: FeedItem = {
      kind: "chip",
      id: item.id,
      context: item.context,
      label: `${item.title} ${spell(enter.target)} · ${summary}`,
      enter: { key: enter.key, target: enter.target },
      ...(running ? { busy: true } : {}),
    }
    return [chip]
  })
  return separateAnswers(folded)
}
