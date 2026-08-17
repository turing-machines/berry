import {
  BLOCK_BLOB,
  BLOCK_MESSAGE,
  BLOCK_PROCESS,
  isObject,
  PART_BLOCK,
  PART_JSON,
  PART_TEXT,
  PROVENANCE_MACHINE,
  SYSTOOL_RUN,
  type BlockView,
  type JsonValue,
  type RecordPage,
} from "../../../server/wire.ts"
import { foldAnswers, readCards, type CardFace } from "./card-spec.ts"

/**
 * The fold from the head's record to feed rows. The record is the truth;
 * this derives a view and invents nothing: user deliveries resolve through
 * `referenced`, a Model call and its result share one card, machine
 * plumbing (seed and branch-setup store pairs) stays out of the chat.
 * Attachments are one reading for every role (§3.6): a block part whose
 * target is a blob descriptor is media; a JSON part carrying `closure`
 * is a landed bundle with its roots.
 */
export type ClosureRootView = Readonly<{ id: string; type?: string; role?: string; text?: string }>

export type AttachmentView =
  | Readonly<{ kind: "media"; block: string; mediaType: string; size: number; name?: string }>
  /** §11.10: a tree-framed result is ONE address — the chip opens the
   * manifest at the frame door, whose redirect serves its origin. */
  | Readonly<{ kind: "tree"; block: string; name: string; files: number }>
  | Readonly<{ kind: "closure"; blocks: number; present: number; roots: readonly ClosureRootView[] }>

/** One slice of a bubble's content in written order: words, or a
 * lifted card face standing at its fence's own place (§12.1) with its
 * state folded from the acts landed for the block. */
export type BubblePart = Readonly<{ kind: "words"; text: string }> | Readonly<{ kind: "card"; face: CardFace }>

export type FeedItem =
  /** §12.1: a message IS its ordered parts — prose and lifted cards
   * interleaved exactly as written (card-spec.ts owns the reading);
   * a card is never gathered after the words. `pending` marks a queued
   * block (§7.4): accepted, not yet delivered — served by the machine,
   * never a glass-local echo. */
  | Readonly<{
      kind: "bubble"
      id: string
      side: "user" | "assistant"
      parts: readonly BubblePart[]
      attachments?: readonly AttachmentView[]
      pending?: true
    }>
  /** §7.5 in the chat reading: an inter-head delivery is PLUMBING —
   * the receiving head's own words carry what matters (the voice
   * speaks the answer, the worker restates the ask), so the delivery
   * itself hides and leaves the typographer's scene break where the
   * turn boundary stood: two adjacent same-voice bubbles never read
   * as one breath. */
  | Readonly<{ kind: "break"; id: string }>
  /** `preview` is the collapsed face — one compact line built by value,
   * never a raw slice through the middle of a JSON token; `body` is the
   * full record, one tap away. */
  | Readonly<{ kind: "card"; id: string; title: string; preview: string; body: string; tone: "ok" | "bad" | "pending" | "info" }>
  /** §13.3: a settled sys_run row IS the spawned head — the chip stands
   * where the spawn happened, chronological in the caller's feed, and
   * the surface it opens is the same one component every head uses. */
  | Readonly<{ kind: "head"; id: string; head: string }>
  /** §12.4: landing is evidence — a result's minted files stand as
   * addressed artifact chips at the result's place, any media type
   * alike, one tap from opening; history never executes. */
  | Readonly<{ kind: "artifacts"; id: string; views: readonly AttachmentView[] }>
  /** §12.4: showing is naming — a settled `surface/<name>` store is the
   * presentation act, recorded at its place; the dock holds the name's
   * present face, and this row opens the named block live. */
  | Readonly<{ kind: "surface"; id: string; name: string; block: string }>

const CLIP = 600
/** The record is the truth: a card carries its FULL text and the view
 * collapses; only a pathological payload is capped, with its size
 * stated instead of a silent cut. */
const FULL_CAP = 16_000

export const clip = (text: string): string => (text.length > CLIP ? `${text.slice(0, CLIP)}…` : text)

const pretty = (value: JsonValue | undefined): string => {
  if (value === undefined) return ""
  const text = JSON.stringify(value, null, 1) ?? ""
  return text.length > FULL_CAP ? `${text.slice(0, FULL_CAP)}… (${text.length} chars)` : text
}

/** The collapsed face of a value: strings clip by themselves, nesting
 * folds to {…}/[n] — a cut lands between tokens, never inside one. */
const previewOf = (value: JsonValue | undefined, depth = 2): string => {
  if (value === undefined) return ""
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value === "string") {
    const flat = value.replace(/\s+/g, " ").trim()
    return JSON.stringify(flat.length > 72 ? `${flat.slice(0, 72)}…` : flat)
  }
  if (Array.isArray(value)) {
    if (depth === 0) return `[${value.length}]`
    const head = value.slice(0, 3).map((member) => previewOf(member as JsonValue, depth - 1))
    return `[${head.join(", ")}${value.length > 3 ? `, …${value.length - 3}` : ""}]`
  }
  const entries = Object.entries(value)
  if (depth === 0) return entries.length === 0 ? "{}" : "{…}"
  const head = entries.slice(0, 6).map(([k, v]) => `${k}: ${previewOf(v as JsonValue, depth - 1)}`)
  return `{${head.join(", ")}${entries.length > 6 ? `, …${entries.length - 6}` : ""}}`
}

/** Text previews collapse whitespace and cut between words. */
const previewText = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > 220 ? `${flat.slice(0, 220)}…` : flat
}

/** The one human line of a call: the first string its input carries —
 * a command, a path, a prompt — never braces when a word will do.
 * Deliberately generic: tools are model-defined, so no tool name is
 * special-cased; a wordless input falls back to its compact face. */
export const salientOf = (input: JsonValue | undefined): string => {
  if (input === undefined || input === null) return ""
  if (typeof input === "string") return previewLine(input)
  if (isObject(input)) {
    for (const value of Object.values(input)) {
      if (typeof value === "string" && value.trim() !== "") return previewLine(value)
    }
  }
  return previewOf(input, 1)
}

/** One line, tighter than a preview — the step row's width is small. */
const previewLine = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > 96 ? `${flat.slice(0, 96)}…` : flat
}

const card = (
  id: string,
  title: string,
  value: JsonValue | undefined,
  tone: "ok" | "bad" | "pending" | "info",
): Extract<FeedItem, { kind: "card" }> => ({ kind: "card", id, title, preview: previewOf(value), body: pretty(value), tone })

const textCard = (
  id: string,
  title: string,
  text: string,
  tone: "ok" | "bad" | "pending" | "info",
): Extract<FeedItem, { kind: "card" }> => ({ kind: "card", id, title, preview: previewText(text), body: text, tone })

const partsOf = (payload: JsonValue): readonly JsonValue[] => {
  if (!isObject(payload) || !Array.isArray(payload["parts"])) return []
  return payload["parts"]
}

const textOf = (payload: JsonValue): string =>
  partsOf(payload)
    .flatMap((part) => (isObject(part) && part["kind"] === PART_TEXT && typeof part["text"] === "string" ? [part["text"]] : []))
    .join("")

const jsonPartOf = (payload: JsonValue): JsonValue | undefined => {
  for (const part of partsOf(payload)) {
    if (isObject(part) && part["kind"] === PART_JSON) return part["value"]
  }
  return undefined
}

const blockPartOf = (payload: JsonValue): string | undefined => {
  for (const part of partsOf(payload)) {
    if (isObject(part) && part["kind"] === PART_BLOCK && typeof part["block"] === "string") return part["block"]
  }
  return undefined
}

const roleOf = (block: BlockView): string =>
  block.type === BLOCK_MESSAGE && isObject(block.payload) && typeof block.payload["role"] === "string" ? block.payload["role"] : ""

/** The one attachment reading (§3.6), the same for every role: a JSON
 * part carrying `closure` is a landed bundle (its roots resolve through
 * `referenced` into compact natures); a block part whose target is a
 * blob descriptor is media, its display name riding as descriptor
 * provenance (§3.7). Closure roots never double as media tiles. */
export const attachmentsOf = (payload: JsonValue, referenced: RecordPage["referenced"]): readonly AttachmentView[] => {
  const views: AttachmentView[] = []
  const closureRoots = new Set<string>()
  for (const part of partsOf(payload)) {
    if (!isObject(part)) continue
    if (part["kind"] === PART_JSON && isObject(part["value"]) && isObject(part["value"]["closure"])) {
      const closure = part["value"]["closure"]
      const rootIds = Array.isArray(closure["roots"]) ? closure["roots"].filter((id): id is string => typeof id === "string") : []
      for (const id of rootIds) closureRoots.add(id)
      views.push({
        kind: "closure",
        blocks: typeof closure["blocks"] === "number" ? closure["blocks"] : rootIds.length,
        present: typeof closure["present"] === "number" ? closure["present"] : 0,
        roots: rootIds.map((id): ClosureRootView => {
          const target = referenced[id]
          if (target === undefined) return { id }
          const text = target.type === BLOCK_MESSAGE ? clip(textOf(target.payload)).slice(0, 80) : ""
          return { id, type: target.type, ...(roleOf(target) === "" ? {} : { role: roleOf(target) }), ...(text === "" ? {} : { text }) }
        }),
      })
      continue
    }
    if (part["kind"] !== PART_BLOCK || typeof part["block"] !== "string" || closureRoots.has(part["block"])) continue
    const target = referenced[part["block"]]
    if (target === undefined || target.type !== BLOCK_BLOB || !isObject(target.payload)) continue
    const data = isObject(target.provenance.data) ? target.provenance.data : undefined
    const name = typeof data?.["name"] === "string" ? data["name"] : undefined
    views.push({
      kind: "media",
      block: part["block"],
      mediaType: typeof target.payload["mediaType"] === "string" ? target.payload["mediaType"] : "application/octet-stream",
      size: typeof target.payload["size"] === "number" ? target.payload["size"] : 0,
      ...(name === undefined ? {} : { name }),
    })
  }
  return views
}

/** §7.5: the sender of a send envelope — provenance only, the same
 * recognizer the machine projects by; content never claims. */
const sendSenderOf = (target: BlockView): string | undefined => {
  const data = target.provenance.kind === PROVENANCE_MACHINE && isObject(target.provenance.data) ? target.provenance.data : undefined
  return data !== undefined && data["op"] === "send" && typeof data["from"] === "string" ? data["from"] : undefined
}

/** One landed block, rendered by what it is — a message speaks, a
 * process record reports, everything else shows its structured view. */
const landedItem = (id: string, target: BlockView, referenced: RecordPage["referenced"]): FeedItem => {
  if (target.type === BLOCK_MESSAGE) {
    // §7.5 in the chat reading: an inter-head delivery hides — the
    // head's own following words carry the content — and leaves a
    // scene break at the turn boundary (a from-bubble once restated
    // every relayed answer right above the voice's own retelling).
    if (sendSenderOf(target) !== undefined) return { kind: "break", id }
    const role = roleOf(target)
    const text = textOf(target.payload)
    const value = jsonPartOf(target.payload)
    if (isObject(value) && typeof value["fault"] === "string") {
      return card(id, `fault ${value["fault"]}`, value["detail"] ?? value["act"] ?? null, "bad")
    }
    if (isObject(value) && typeof value["page"] === "string") {
      // §12.2: a page's death is an act too — drawn as the failure it is.
      if (value["fault"] !== undefined) return card(id, "page fault", value["fault"], "bad")
      return card(id, "page act", value["event"] ?? null, "info")
    }
    if (isObject(value) && typeof value["closed"] === "string") {
      // §6.7: closure evidence — a worker's RETURN stands as the head's
      // own chip, the same row its spawn stands as; both ends of the
      // worker's life are one derived row, and its report is one tap
      // inside. A raw "user" card once dressed every returned worker
      // as an anonymous message.
      return { kind: "head", id, head: value["closed"] }
    }
    const attachments = attachmentsOf(target.payload, referenced)
    if (text !== "" || attachments.length > 0) {
      return {
        kind: "bubble",
        id,
        side: role === "assistant" ? "assistant" : "user",
        parts: text === "" ? [] : [{ kind: "words", text }],
        ...(attachments.length === 0 ? {} : { attachments }),
      }
    }
    return card(id, role === "" ? target.type : role, target.payload, "info")
  }
  if (target.type === BLOCK_PROCESS && isObject(target.payload)) {
    const event = String(target.payload["event"] ?? "")
    const path = typeof target.payload["path"] === "string" ? ` ${target.payload["path"]}` : ""
    if (event === "exit") {
      return textCard(id, "process exit", `code ${String(target.payload["code"])}`, "info")
    }
    if (event === "lost") return textCard(id, "process lost", "no exit was observed", "bad")
    const part = target.payload["part"]
    const body = isObject(part) && typeof part["text"] === "string" ? part["text"] : pretty(part)
    return textCard(id, `process ${event}${path}`, body, "info")
  }
  if (target.type === BLOCK_BLOB && isObject(target.payload)) {
    return textCard(id, `blob ${String(target.payload["mediaType"] ?? "")}`, `${String(target.payload["size"] ?? "?")} bytes`, "info")
  }
  return card(id, target.type, target.payload, "info")
}

/** §12.4: landing is evidence — a successful result's minted files
 * stand as artifact chips at the result's place, EVERY media type
 * alike (the html specialness died with frames-in-history), and a
 * tree-framed result stands as one site chip: one address, its paths
 * resolving at the frame door. */
const artifactsOf = (
  payload: { readonly [key: string]: JsonValue },
  referenced: RecordPage["referenced"],
): readonly AttachmentView[] => {
  if (payload["status"] !== "ok") return []
  const views: AttachmentView[] = []
  const files = payload["files"]
  if (isObject(files)) {
    for (const [path, id] of Object.entries(files)) {
      if (typeof id !== "string") continue
      const target = referenced[id]
      if (target === undefined || target.type !== BLOCK_BLOB || !isObject(target.payload)) continue
      views.push({
        kind: "media",
        block: id,
        mediaType: typeof target.payload["mediaType"] === "string" ? target.payload["mediaType"] : "application/octet-stream",
        size: typeof target.payload["size"] === "number" ? target.payload["size"] : 0,
        name: path,
      })
    }
  }
  const tree = payload["tree"]
  if (typeof tree === "string") {
    const manifest = referenced[tree]
    const parts = manifest !== undefined && manifest.type === BLOCK_MESSAGE && isObject(manifest.payload) ? manifest.payload["parts"] : undefined
    const first = Array.isArray(parts) ? parts[0] : undefined
    const map = isObject(first) && first["kind"] === PART_JSON && isObject(first["value"]) ? first["value"] : undefined
    views.push({ kind: "tree", block: tree, name: "site", files: map === undefined ? 0 : Object.keys(map).length })
  }
  return views
}

/** §12.4: showing is naming — a settled store under `surface/<name>` IS
 * the presentation act, and the feed records the fact at its place. A
 * cleared name is a fact too: the face went down. */
const presentationOf = (resultId: string, payload: { readonly [key: string]: JsonValue }): FeedItem | undefined => {
  if (payload["status"] !== "ok") return undefined
  const store = payload["store"]
  if (!isObject(store) || typeof store["key"] !== "string" || !store["key"].startsWith("surface/")) return undefined
  const name = store["key"].slice("surface/".length)
  const block = store["block"]
  if (typeof block !== "string") return textCard(`${resultId}·surface`, `surface ${name}`, "taken down", "info")
  return { kind: "surface", id: `${resultId}·surface`, name, block }
}

/** §12.4: every naming is a fact on the record — a name's face history
 * derives from the same presentation facts the feed draws, oldest
 * first, `null` marking a takedown; the fold's present face is the
 * last standing entry. The record is the VISIBLE trajectory, so the
 * history reaches exactly as deep as the window does. */
export type FaceFact = Readonly<{ block: string | null; at: string }>

export const faceHistoryOf = (page: RecordPage, key: string): readonly FaceFact[] => {
  const facts: FaceFact[] = []
  for (const block of page.record) {
    if (block.type !== BLOCK_MESSAGE || !isObject(block.payload) || roleOf(block) !== "tool_result") continue
    if (block.payload["status"] !== "ok") continue
    const store = block.payload["store"]
    if (!isObject(store) || store["key"] !== key) continue
    facts.push({ block: typeof store["block"] === "string" ? store["block"] : null, at: block.id })
  }
  return facts
}

/** A non-success shows everything it holds: the fault's code and detail,
 * and every diagnostic part's own text — a card that hides the evidence
 * sends the reader to the raw record for what the result already carries. */
const resultSummary = (
  payload: { readonly [key: string]: JsonValue },
  referenced: RecordPage["referenced"],
): Readonly<{ line: string; tone: "ok" | "bad" | "info" }> => {
  const status = String(payload["status"] ?? "")
  if (status === "ok") {
    const operation = payload["operation"]
    if (isObject(operation) && operation["status"] === "error") {
      const code = typeof operation["code"] === "string" ? operation["code"] : "operation_error"
      const message = typeof operation["message"] === "string" ? ` · ${operation["message"]}` : ""
      return { line: `operation · ${code}${message}`, tone: "info" }
    }
    const fields = Object.keys(payload)
      .filter((key) => key !== "role" && key !== "call" && key !== "status")
      .sort()
    return { line: `ok${fields.length > 0 ? ` · ${fields.join(", ")}` : ""}`, tone: "ok" }
  }
  const fault = payload["fault"]
  const code = isObject(fault) && typeof fault["code"] === "string" ? fault["code"] : status
  const detail = isObject(fault) && fault["detail"] !== undefined ? ` ${JSON.stringify(fault["detail"]) ?? ""}` : ""
  const evidence: string[] = []
  const parts = payload["parts"]
  if (Array.isArray(parts)) {
    for (const part of parts.slice(0, 4)) {
      if (!isObject(part) || typeof part["block"] !== "string") continue
      const target = referenced[part["block"]]
      if (target === undefined || target.type !== BLOCK_PROCESS || !isObject(target.payload)) continue
      const unit = target.payload["part"]
      if (isObject(unit) && typeof unit["text"] === "string") evidence.push(unit["text"].length > FULL_CAP ? unit["text"].slice(0, FULL_CAP) : unit["text"])
    }
  }
  return { line: [`${status} · ${code}${detail}`, ...evidence].join("\n"), tone: "bad" }
}

/** The chat reading of a work run: ONE collapsed trace line AT THE
 * RUN'S PLACE that NAMES what it folds — counts and tools, never a
 * bare mark. This is the elision law the record plane already obeys
 * (a redaction mark counts the chars it scrubbed): the first cut
 * FILTERED work out of the chat reading, two fragments of one working
 * turn became neighbours, and the scene-break dots between them told
 * the user the author paused where the machine had in fact acted —
 * with the announcing colon left pointing at nothing. The tone is the
 * run's worst: a problem never hides (§14.10). */
export const stackFaceOf = (
  cards: readonly Extract<FeedItem, { kind: "card" }>[],
): Readonly<{ label: string; tone: "ok" | "bad" | "pending" | "info" }> => {
  const counts = new Map<string, number>()
  for (const card of cards) counts.set(card.title, (counts.get(card.title) ?? 0) + 1)
  // Names alone, each with its count — a total would restate what the
  // list already says; the fold still hides nothing it does not name.
  const label = [...counts.entries()].map(([title, n]) => (n > 1 ? `${title} ×${n}` : title)).join(", ")
  const tone = cards.some((c) => c.tone === "bad") ? "bad" : cards.some((c) => c.tone === "pending") ? "pending" : "ok"
  return { label, tone }
}

/** Consecutive work steps fold into ONE group — a single bounded
 * object in the feed, not a scatter of full-width lines. Anything
 * that is not a step (a bubble, evidence, a chip) breaks the run.
 * The group's id is its first step's, stable across refreshes. */
export type StepsRun = Readonly<{ kind: "steps"; id: string; cards: readonly Extract<FeedItem, { kind: "card" }>[] }>
export type FeedRun = Exclude<FeedItem, { kind: "card" }> | StepsRun

/** The inline join (the ":" law): a work run standing DIRECTLY after
 * the same turn's assistant document is that document's own tail —
 * its trace flows inline after the words that announced it. A run
 * with no preceding assistant prose (a call-only turn opening, a run
 * after the user's words, after a chip) stands alone as a block
 * trace. Pure over the runs, so the pairing is witnessed without a
 * browser. */
export const joinsPrecedingBubble = (runs: readonly FeedRun[], at: number): boolean => {
  const run = runs[at]
  const prior = runs[at - 1]
  return run !== undefined && run.kind === "steps" && prior !== undefined && prior.kind === "bubble" && prior.side === "assistant"
}

export const groupRuns = (items: readonly FeedItem[]): readonly FeedRun[] => {
  const runs: FeedRun[] = []
  let cards: Extract<FeedItem, { kind: "card" }>[] = []
  const flush = (): void => {
    if (cards.length === 0) return
    runs.push({ kind: "steps", id: `steps·${cards[0]?.id ?? ""}`, cards })
    cards = []
  }
  for (const item of items) {
    if (item.kind === "card") {
      cards.push(item)
      continue
    }
    flush()
    runs.push(item)
  }
  flush()
  return runs
}

/** §12.1: the acts landed for each block — one pre-pass, so a card's
 * state folds from the same record its face stands in. Only `event`
 * acts feed a card; a `fault` act is the frame's report, not an answer. */
const actsOf = (page: RecordPage): ReadonlyMap<string, readonly JsonValue[]> => {
  const acts = new Map<string, JsonValue[]>()
  for (const block of page.record) {
    if (block.type !== BLOCK_MESSAGE || !isObject(block.payload) || roleOf(block) !== "user") continue
    const value = jsonPartOf(block.payload)
    if (!isObject(value) || typeof value["page"] !== "string" || value["event"] === undefined) continue
    const held = acts.get(value["page"]) ?? []
    held.push(value["event"])
    acts.set(value["page"], held)
  }
  return acts
}

/** THE PAGE IS THE PROOF (§10.6): one pure verdict over an accepted
 * read — the transient (the record's streaming remainder) dies exactly
 * when the page's tip MOVED: the record itself acknowledges the
 * settlement, whichever notice arrives first. Notice order is a wire
 * accident: a waiting head's stdout queue notice once re-read the record
 * inside the commit→settled window, and the landed words stood twice
 * beside their own stream. `restore` re-syncs from the register only
 * on an unmoved tip outside any settlement wait — never resurrecting
 * text a moved tip already landed. */
export const transientVerdict = (
  input: Readonly<{ previousTip: string | undefined; tip: string; awaitedSettlement: boolean; registerText: string | undefined }>,
): Readonly<{ kind: "clear" } | { kind: "restore"; text: string } | { kind: "keep" }> => {
  if (input.previousTip !== undefined && input.tip !== input.previousTip) return { kind: "clear" }
  if (!input.awaitedSettlement && input.registerText !== undefined) return { kind: "restore", text: input.registerText }
  return { kind: "keep" }
}

export const buildFeed = (page: RecordPage, busy = false): readonly FeedItem[] => {
  const items: FeedItem[] = []
  const acts = actsOf(page)
  const cards = new Map<string, { item: FeedItem & { kind: "card" }; at: number; shown: boolean; tool: string }>()

  for (const block of page.record) {
    if (block.type !== BLOCK_MESSAGE || !isObject(block.payload)) {
      items.push(card(block.id, block.type, block.payload, "info"))
      continue
    }
    const role = roleOf(block)

    if (role === "user") {
      const wrapped = blockPartOf(block.payload)
      if (wrapped !== undefined) {
        const target = page.referenced[wrapped]
        items.push(target === undefined ? textCard(block.id, "block", wrapped, "info") : landedItem(block.id, target, page.referenced))
        continue
      }
      const text = textOf(block.payload)
      if (text !== "") {
        items.push({ kind: "bubble", id: block.id, side: "user", parts: [{ kind: "words", text }] })
        continue
      }
      items.push(landedItem(block.id, block, page.referenced))
      continue
    }

    if (role === "assistant") {
      // §12.1: fenced component specs lift into cards at their own
      // place in the words; an unreadable fence stays in the text.
      const segments = readCards(textOf(block.payload))
      const answers = foldAnswers(acts.get(block.id) ?? [])
      const parts = segments.map(
        (segment): BubblePart =>
          segment.kind === "card" ? { kind: "card", face: { block: block.id, spec: segment.spec, answers } } : segment,
      )
      // §3.6: an assistant pass that produced media references its own
      // descriptors — the same one attachment reading as user deliveries.
      const attachments = attachmentsOf(block.payload, page.referenced)
      if (parts.length > 0 || attachments.length > 0) {
        items.push({
          kind: "bubble",
          id: block.id,
          side: "assistant",
          parts,
          ...(attachments.length === 0 ? {} : { attachments }),
        })
      }
      continue
    }

    if (role === "tool_call") {
      // §13.3: a MODEL's act and a DOOR's act alike are the user's own
      // history — the call button's run wears adapter provenance and
      // once vanished with the machine plumbing, leaving a finished
      // call with an empty feed. Only the machine's own pairs (seed,
      // branch setup) stay out.
      const shown = block.provenance.kind !== PROVENANCE_MACHINE
      const tool = String(block.payload["tool"] ?? "")
      const repeated = typeof block.payload["repeated"] === "number" ? ` ×${block.payload["repeated"]}` : ""
      const entry = {
        item: {
          kind: "card" as const,
          id: block.id,
          title: `${tool}${repeated}`,
          // The collapsed face is the call's one human line; the full
          // input stands in the body, one tap away.
          preview: salientOf(block.payload["input"]),
          body: pretty(block.payload["input"] ?? null),
          tone: "pending" as const,
        },
        at: items.length,
        shown,
        tool,
      }
      cards.set(block.id, entry)
      if (shown) items.push(entry.item)
      continue
    }

    if (role === "tool_result") {
      const call = typeof block.payload["call"] === "string" ? block.payload["call"] : ""
      const summary = resultSummary(block.payload, page.referenced)
      // §12.4: landing is evidence — the minted files stand as chips
      // right after the settled card; showing is naming — a surface/*
      // store records the presentation. History never executes.
      const artifacts = artifactsOf(block.payload, page.referenced)
      const presented = presentationOf(block.id, block.payload)
      const evidence: FeedItem[] = [
        ...(artifacts.length === 0 ? [] : [{ kind: "artifacts" as const, id: `${block.id}·files`, views: artifacts }]),
        ...(presented === undefined ? [] : [presented]),
      ]
      const open = cards.get(call)
      if (open === undefined) {
        items.push(textCard(block.id, "result", summary.line, summary.tone), ...evidence)
        continue
      }
      // §13.3: a sys_run that answered with a head folds into that
      // head's chip — the record's own evidence, standing where the
      // spawn happened; a failed run stays an ordinary faulted card.
      if (open.tool === SYSTOOL_RUN && summary.tone === "ok" && typeof block.payload["head"] === "string") {
        if (open.shown) items[open.at] = { kind: "head", id: open.item.id, head: block.payload["head"] }
        continue
      }
      // A plain success keeps its one human line. A tool failure or an
      // operation refusal adds its code below: neither problem belongs
      // one tap away, while their tones still distinguish implementation
      // failure from a healthy tool reporting an entity-level outcome.
      const settledCard: FeedItem & { kind: "card" } = {
        ...open.item,
        preview: summary.tone === "ok" ? open.item.preview : `${open.item.preview}\n${previewText(summary.line)}`,
        body: `${open.item.body}\n${summary.line}`,
        tone: summary.tone,
      }
      if (open.shown) items[open.at] = settledCard
      items.push(...evidence)
      continue
    }

    if (role === "system") continue // standing prompt content projects as context, never as chat

    const text = textOf(block.payload)
    items.push(text === "" ? card(block.id, role === "" ? "message" : role, block.payload, "info") : textCard(block.id, role === "" ? "message" : role, text, "info"))
  }

  // §7.4: the queue is the machine's truth of what is pending — accepted
  // input not yet delivered stands at the tail as pending rows, the same
  // reading a delivery gets (a glass once kept an optimistic mirror that
  // lost the user's words on reload and spun forever after a cancel).
  // A §7.7 flush empties the served queue, and the rows die with it.
  // A BUSY head has already TAKEN its standing queue (the pass served
  // it at composition; the dequeue lands with the settle) — dressing a
  // served input as "pending" spun a wait sign over an instant, done
  // step for the whole length of the model's thinking.
  for (const block of page.queue) {
    const item = landedItem(`queued·${block.id}`, block, page.referenced)
    if (busy) items.push(item)
    else if (item.kind === "bubble") items.push({ ...item, pending: true })
    else if (item.kind === "card") items.push({ ...item, tone: "pending" })
    else items.push(item)
  }

  return coalesceArtifacts(collapseBreaks(items))
}

/** The typographer's rule for scene breaks: one between two standing
 * neighbours, never at an edge, never doubled — a break marks a hidden
 * turn boundary, and an empty scene needs no marking. */
export const collapseBreaks = (items: readonly FeedItem[]): readonly FeedItem[] => {
  const kept: FeedItem[] = []
  for (const item of items) {
    if (item.kind !== "break") {
      kept.push(item)
      continue
    }
    const prior = kept[kept.length - 1]
    if (prior === undefined || prior.kind === "break") continue
    kept.push(item)
  }
  while (kept.length > 0 && kept[kept.length - 1]?.kind === "break") kept.pop()
  return kept
}

/** §12.4: consecutive evidence coalesces — a batch of results each
 * minting files (a frame extractor's five pins) reads as ONE gallery,
 * never a column of single tiles. Artifact rows separated only by
 * step cards fold into one row at the run's end; the cards keep
 * their places above it, and any other row breaks the run. */
const coalesceArtifacts = (items: readonly FeedItem[]): readonly FeedItem[] => {
  const grouped: FeedItem[] = []
  for (let at = 0; at < items.length; at++) {
    const item = items[at]!
    if (item.kind !== "artifacts") {
      grouped.push(item)
      continue
    }
    const views = [...item.views]
    let end = at
    for (let ahead = at + 1; ahead < items.length; ahead++) {
      const candidate = items[ahead]!
      if (candidate.kind === "artifacts") {
        views.push(...candidate.views)
        end = ahead
        continue
      }
      if (candidate.kind === "card") continue // a step between two evidence rows rides within the run
      break
    }
    for (let between = at + 1; between <= end; between++) {
      const mid = items[between]!
      if (mid.kind === "card") grouped.push(mid)
    }
    grouped.push(end === at ? item : { kind: "artifacts", id: item.id, views })
    at = end
  }
  return grouped
}
