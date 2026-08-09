// Explicit extensions: this projection is under witness from the root
// suite, and Node's resolver has no bundler to guess them for it.
import { isObject, type BlockView, type HeadPage, type JsonValue } from "./api.ts"
import { type ScreenPatch, type Spec, foldData, readMessage, readPatch, readSpec, unresolved } from "./spec.ts"
import { SCREEN_MEDIA_TYPE, splitWrittenScreens } from "../../aci/written-screen.ts"
import { readPackage } from "../../aci/screen-package.ts"

/**
 * Pure feed projection: trajectory blocks in, display items out. No state,
 * no network — the one place that decides how machine records read as chat.
 */
export type FeedMode = "chat" | "trace"

/** A blob reference resolved for display: the addressable block id plus the
 * descriptor facts a tile needs. */
export type AttachmentRef = Readonly<{
  block: string
  mediaType: string
  size: number
  label: string
  /** A screen PACKAGE (§11): many files under one manifest block, served
   * from their own origin so the page's relative paths resolve. The block
   * is the manifest, and the bytes behind it are its entry's. */
  package?: true
}>

export type Bubble = Readonly<{
  kind: "bubble"
  id: string
  role: "user" | "assistant"
  text: string
  extras: readonly string[]
  attachments: readonly AttachmentRef[]
  /** The block this bubble came from. REQUIRED of every row whose id is
   * not itself a block id: the chronology is claimed per block, so a
   * derived row without an anchor claims a fresh place and drifts to the
   * tail of the feed on the next full read. */
  source?: string
}>

/** Agent artifacts: blob parts of a tool result surfaced as a tile row.
 * `source` is the result block — the chronological anchor. */
export type Files = Readonly<{
  kind: "files"
  id: string
  source: string
  items: readonly AttachmentRef[]
}>

export type Card = Readonly<{
  kind: "card"
  id: string
  title: string
  status?: string
  tone: "ok" | "pending" | "bad" | "muted"
  body?: string
  /** The block this row came from — REQUIRED of every derived row (see
   * Bubble): the chronology is claimed per block, and a row without an
   * anchor drifts to the tail on the next full read. */
  source?: string
}>

/**
 * A screen produced on this trajectory. One kind, two faces, because
 * placement follows the payload and not a second code path: a PAGE (a
 * text/html blob) stands in the pane and keeps a chip here, while a SPEC
 * (components over this display's catalog) is the card itself, drawn in
 * place. `block` is the screen's own identity — what an act names.
 * `source` is the block it came with: the chronological anchor, exactly as
 * a files row carries one. Without it a derived row claims a fresh order
 * and drifts to the end of the feed on the next full read.
 */
export type Screen = Readonly<{
  kind: "screen"
  id: string
  source: string
  block: string
  /** A revision that a later one replaced: history, and history takes no
   * acts — pressing a card that was already replaced would write into the
   * state its successor owns. */
  superseded?: boolean
  view:
    | Readonly<{ kind: "page"; item: AttachmentRef }>
    | Readonly<{ kind: "spec"; spec: Spec; data: Readonly<{ [key: string]: JsonValue }> }>
}>

export type FeedItem = Bubble | Card | Files | Screen

/**
 * A block id, short enough to read. The address carries its scheme, and
 * the scheme is the SAME for every block — a live tape labeled a screen
 * "sha256:6", eight characters that name nothing and distinguish nothing.
 * What tells one block from another is the head of its digest.
 */
export const short = (id: string): string => {
  const at = id.indexOf(":")
  return at === -1 ? id.slice(0, 8) : id.slice(at + 1, at + 9)
}

export const clip = (text: string, max = 600): string => (text.length > max ? `${text.slice(0, max)} …` : text)

export const pretty = (value: JsonValue): string => {
  const text = JSON.stringify(value, null, 1)
  return text === undefined ? "null" : text
}

/** Block-part references of a message block: a landed input references the
 * enqueued block the surface may already know as its own pending send. */
export const blockPartRefs = (block: BlockView): readonly string[] => {
  if (block.type !== "message" || !isObject(block.payload)) return []
  const parts = block.payload["parts"]
  if (!Array.isArray(parts)) return []
  const refs: string[] = []
  for (const part of parts) {
    if (isObject(part) && part["kind"] === "block" && typeof part["block"] === "string") refs.push(part["block"])
  }
  return refs
}

/** A record holding text or JSON of its OWN speaks; one holding only
 * references carries someone else's words. The machine does both, and only
 * the first is machinery. */
const speaksOwnWords = (parts: JsonValue | undefined): boolean =>
  Array.isArray(parts) &&
  parts.some((part) => isObject(part) && (part["kind"] === "text" || part["kind"] === "json"))

/** The machine speaking, at whatever depth it wrapped itself: its own words
 * here, or a landing whose whole content is a record it wrote. */
const isMachinery = (block: BlockView, linked: Readonly<{ [id: string]: BlockView }>): boolean => {
  if (block.provenance.kind !== "machine") return false
  if (!isObject(block.payload)) return false
  if (speaksOwnWords(block.payload["parts"])) return true
  return blockPartRefs(block).some((id) => {
    const carried = linked[id]
    return carried !== undefined && isMachinery(carried, linked)
  })
}

const ATTACHED_LABEL = /^attached file: (.+)$/

/** Read a linked blob block's descriptor facts. */
const attachmentOf = (id: string, referenced: BlockView, label: string): AttachmentRef => {
  const payload = isObject(referenced.payload) ? referenced.payload : {}
  return {
    block: id,
    mediaType: typeof payload["mediaType"] === "string" ? payload["mediaType"] : "application/octet-stream",
    size: typeof payload["size"] === "number" ? payload["size"] : 0,
    label,
  }
}

/** One displayable piece of a message, in the order its parts hold it.
 * THE ORDER IS CONTENT: a page the model wrote between two paragraphs
 * stands between them, and a projection that flattens parts first can only
 * put every screen above the words it was written under. */
export type PartItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "extra"; text: string }>
  | Readonly<{ kind: "file"; ref: AttachmentRef }>

/** Walk message parts into displayable pieces, resolving up to two levels
 * of block references through the linked map (landing -> attachment
 * message -> blob). The "attached file:" line becomes the tile label
 * instead of bubble text. */
export const walkParts = (
  parts: JsonValue,
  linked: Readonly<{ [id: string]: BlockView }>,
  depth = 0,
): readonly PartItem[] => {
  if (!Array.isArray(parts)) return []
  const items: PartItem[] = []
  const texts = { push: (text: string) => items.push({ kind: "text", text }) }
  const extras = { push: (text: string) => items.push({ kind: "extra", text }) }
  const attachments = { push: (ref: AttachmentRef) => items.push({ kind: "file", ref }) }
  let pendingLabel: string | undefined
  for (const part of parts) {
    if (!isObject(part)) continue
    if (part["kind"] === "text" && typeof part["text"] === "string") {
      const labelled = ATTACHED_LABEL.exec(part["text"])
      if (labelled !== null) {
        pendingLabel = labelled[1]!
        continue
      }
      texts.push(part["text"])
      continue
    }
    if (part["kind"] === "json") {
      extras.push(clip(pretty(part["value"] ?? null)))
      continue
    }
    if (part["kind"] === "block" && typeof part["block"] === "string") {
      const id = part["block"]
      const referenced = linked[id]
      if (referenced === undefined || depth > 1) {
        extras.push(`[block ${short(id)}]`)
        continue
      }
      if (referenced.type === "blob") {
        attachments.push(attachmentOf(id, referenced, pendingLabel ?? short(id)))
        pendingLabel = undefined
        continue
      }
      if (referenced.type === "message" && isObject(referenced.payload)) {
        // A manifest is not a message to unfold: it is ONE screen, and its
        // files are its own, reached through its origin and never spilled
        // into the chat as loose attachments.
        const held = readPackage(referenced.payload as never)
        if (held !== undefined) {
          const sizes = [...held.files.values()].map((file) => {
            const blob = linked[file]
            return isObject(blob?.payload) && typeof blob.payload["size"] === "number" ? blob.payload["size"] : 0
          })
          items.push({
            kind: "file",
            ref: {
              block: id,
              mediaType: SCREEN_MEDIA_TYPE,
              size: sizes.reduce((total, size) => total + size, 0),
              label: held.entry ?? `${String(held.files.size)} files`,
              package: true,
            },
          })
          continue
        }
        items.push(...walkParts(referenced.payload["parts"] ?? null, linked, depth + 1))
        continue
      }
      if (referenced.type === "process" && isObject(referenced.payload)) {
        // A delivered process record IS its content: stdout/stderr text
        // reads as lines, a referenced blob is the artifact the process
        // produced — a screen, an image — and renders as its tile. Exits
        // and undecodable records stay silent machinery.
        const inner = isObject(referenced.payload["part"]) ? referenced.payload["part"] : undefined
        if (inner !== undefined && inner["kind"] === "text" && typeof inner["text"] === "string") {
          extras.push(clip(inner["text"]))
        } else if (inner !== undefined && inner["kind"] === "json") {
          extras.push(clip(pretty(inner["value"] ?? null)))
        } else if (inner !== undefined && inner["kind"] === "block" && typeof inner["block"] === "string") {
          const blob = linked[inner["block"]]
          if (blob !== undefined && blob.type === "blob") {
            attachments.push(attachmentOf(inner["block"], blob, pendingLabel ?? short(inner["block"])))
            pendingLabel = undefined
          } else {
            extras.push(`[block ${short(inner["block"])}]`)
          }
        }
        continue
      }
      extras.push(`[${referenced.type} ${short(id)}]`)
    }
  }
  return items
}

/** The flattened reading, for the projections that need one string: the
 * fold OVER the walk, never a second walk of its own. */
export const resolveParts = (
  parts: JsonValue,
  linked: Readonly<{ [id: string]: BlockView }>,
  depth = 0,
): Readonly<{ text: string; extras: readonly string[]; attachments: readonly AttachmentRef[] }> => {
  const items = walkParts(parts, linked, depth)
  return {
    text: items.flatMap((item) => (item.kind === "text" ? [item.text] : [])).join("\n"),
    extras: items.flatMap((item) => (item.kind === "extra" ? [item.text] : [])),
    attachments: items.flatMap((item) => (item.kind === "file" ? [item.ref] : [])),
  }
}

/** The machine's queue projected for display: inputs it accepted but has
 * not landed yet. They render as pending bubbles from the machine's own
 * state, so a reload mid-Step never hides what the user already said. */
export const queuedBubbles = (page: HeadPage): readonly Bubble[] => {
  const bubbles: Bubble[] = []
  for (const id of page.head.inputQueue) {
    const block = page.linked[id]
    if (block === undefined || block.type !== "message" || !isObject(block.payload)) continue
    if (block.payload["role"] !== "user") continue
    if (isScreenEvent(block)) continue
    const { text, extras, attachments } = resolveParts(block.payload["parts"] ?? null, page.linked)
    const files = attachments.filter((attachment) => !isScreenRef(attachment))
    if (text === "" && extras.length === 0 && files.length === 0) continue
    bubbles.push({ kind: "bubble", id, role: "user", text, extras, attachments: files })
  }
  return bubbles
}

/** Joined text of every model-authored assistant block, newest last — the
 * committed copies a streaming transient deduplicates against. Compare a
 * transient against `settledOf`, never against its raw text: what the
 * model streamed and what the record keeps are no longer the same string
 * once a written page leaves the words as bytes. */
export const settledOf = (streamed: string): string =>
  splitWrittenScreens(streamed)
    .flatMap((run) => (run.kind === "screen" ? [] : [run.kind === "text" ? run.text : run.source]))
    .join("\n")

export const llmAssistantTexts = (page: HeadPage): readonly string[] => {
  const texts: string[] = []
  for (const block of page.trajectory) {
    if (block.type !== "message" || block.provenance.kind !== "llm" || !isObject(block.payload)) continue
    if (block.payload["role"] !== "assistant") continue
    const { text } = resolveParts(block.payload["parts"] ?? null, {})
    if (text !== "") texts.push(text)
  }
  return texts
}

/** Blob parts of a tool result resolved into attachment tiles; the paired
 * call's `file` input names the artifact when it can. */
const resultAttachments = (
  payload: Readonly<{ [key: string]: JsonValue }>,
  linked: Readonly<{ [id: string]: BlockView }>,
  callFile: string | undefined,
): readonly AttachmentRef[] => {
  const parts = payload["parts"]
  if (!Array.isArray(parts)) return []
  const items: AttachmentRef[] = []
  for (const part of parts) {
    if (!isObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") continue
    const id = part["block"]
    const referenced = linked[id]
    if (referenced === undefined || referenced.type !== "blob") continue
    const base = callFile === undefined ? short(id) : (callFile.split("/").pop() ?? callFile)
    items.push(attachmentOf(id, referenced, base))
  }
  return items
}

const resultTone = (status: string): Card["tone"] =>
  status === "ok" ? "ok" : status === "pending" ? "pending" : "bad"

/** A surface-authored act (§7 screen ingress): the user already SAW it —
 * they performed it on the screen. Chat stays clean; trace shows the record. */
export const isScreenEvent = (block: BlockView): boolean =>
  block.provenance.kind === "adapter" &&
  isObject(block.provenance.data) &&
  block.provenance.data["adapter"] === "screen"

/** The act a screen event carries: the screen it names and the data it
 * wrote. The card's state folds from exactly these (§7 screen ingress). */
const screenActOf = (block: BlockView): Readonly<{ screen: string; data: { [key: string]: JsonValue } }> | undefined => {
  if (!isScreenEvent(block) || block.type !== "message" || !isObject(block.payload)) return undefined
  const parts = block.payload["parts"]
  if (!Array.isArray(parts)) return undefined
  for (const part of parts) {
    if (!isObject(part) || part["kind"] !== "json" || !isObject(part["value"])) continue
    const value = part["value"]
    const screen = value["screen"]
    const target = isObject(screen) && typeof screen["block"] === "string" ? screen["block"] : undefined
    if (target === undefined) continue
    const event = value["event"]
    const data = isObject(event) && isObject(event["data"]) ? event["data"] : {}
    return { screen: target, data }
  }
  return undefined
}

/** The writes the AUTHOR put into a card that already stands: a data-only
 * envelope, in a message of its own words or in a JSON part of a tool
 * result. It is the same kind of write a user's act makes, so it folds
 * through the same span — no second state, no second path. */
const writtenPatchesOf = (block: BlockView): readonly ScreenPatch[] => {
  if (!isObject(block.payload)) return []
  // A message carries parts; a process record carries the one frame it
  // delivered — a dispatched tool answers through its own stdout, and the
  // write must not depend on which door the bytes came through.
  const raw = block.payload["parts"]
  const single = block.payload["part"]
  const parts = Array.isArray(raw) ? raw : isObject(single) ? [single] : []
  const found: ScreenPatch[] = []
  for (const part of parts) {
    if (!isObject(part)) continue
    if (part["kind"] === "json") {
      const patch = readPatch(part["value"] ?? null)
      if (patch !== undefined) found.push(patch)
    } else if (part["kind"] === "text" && typeof part["text"] === "string") {
      for (const segment of readMessage(part["text"]).segments) {
        if (segment.kind === "patch") found.push(segment.patch)
      }
    }
  }
  return found
}

/** One act as the fold needs it: the screen it names, what it wrote, and
 * WHERE on the trajectory it landed — a revision shows the acts it
 * received while it was the live card, so scrolling back shows what stood
 * there then instead of today's state pasted over yesterday. */
type Act = Readonly<{ screen: string; data: Readonly<{ [key: string]: JsonValue }>; at: number }>

const actsOf = (page: HeadPage): readonly Act[] => {
  const acts: Act[] = []
  let at = 0
  const consider = (block: BlockView | undefined): void => {
    if (block === undefined) return
    const act = screenActOf(block)
    if (act !== undefined) acts.push({ screen: act.screen, data: act.data, at })
    for (const patch of writtenPatchesOf(block)) acts.push({ screen: patch.at, data: patch.data, at })
  }
  for (const block of page.trajectory) {
    consider(block)
    // A landed act stands behind the machine's wrapper on the trajectory.
    for (const id of blockPartRefs(block)) consider(page.linked[id])
    at += 1
  }
  // Accepted but not yet landed acts count too: the card must not forget a
  // choice while the machine is still catching up.
  for (const id of page.head.inputQueue) consider(page.linked[id])
  return acts
}

/** A message part that IS an interface: the spec lane's self-declaration. */
const specOfParts = (parts: JsonValue): Spec | undefined => {
  if (!Array.isArray(parts)) return undefined
  for (const part of parts) {
    if (!isObject(part) || part["kind"] !== "json") continue
    const spec = readSpec(part["value"] ?? null)
    if (spec !== undefined) return spec
  }
  return undefined
}

/** The block a landing wrapper delivers, when it is a screen event: the
 * trajectory holds the machine's wrapper, the event stands linked behind
 * it — suppression must look through, or the wrapper re-renders the act. */
const landedScreenEvent = (
  block: BlockView,
  linked: Readonly<{ [id: string]: BlockView }>,
): BlockView | undefined => {
  if (block.provenance.kind !== "machine") return undefined
  const refs = blockPartRefs(block)
  if (refs.length !== 1) return undefined
  const referenced = linked[refs[0]!]
  return referenced !== undefined && isScreenEvent(referenced) ? referenced : undefined
}

/** A screen reference: text/html renders in the pane, never as a feed
 * tile — the pane auto-opens on a fresh screen and the header reopens it. */
export const isScreenRef = (attachment: AttachmentRef): boolean => attachment.mediaType === SCREEN_MEDIA_TYPE

/**
 * The screen a Head WEARS: the one its `screen/<head>` ref pins, and
 * otherwise the newest screen it holds. The pin is the machine's word —
 * re-pointing that ref is how a Head changes its face — and the default is
 * derived here, where the whole page is already in hand.
 */
export const faceOf = (page: HeadPage): AttachmentRef | undefined => {
  const pinned = page.face === undefined ? undefined : page.linked[page.face]
  if (pinned !== undefined && pinned.type === "blob") {
    const attachment = attachmentOf(page.face!, pinned, short(page.face!))
    if (isScreenRef(attachment)) return attachment
  }
  return newestScreenOf(page)
}

/**
 * The newest screen a page holds — the face. Scanned from the trajectory
 * and its linked blocks directly (tool results, deliveries, wrappers, the
 * queue), so it never depends on what the feed chooses to display.
 */
export const newestScreenOf = (page: HeadPage): AttachmentRef | undefined => {
  let found: AttachmentRef | undefined
  const consider = (id: string): void => {
    const referenced = page.linked[id]
    if (referenced === undefined) return
    if (referenced.type === "blob") {
      const attachment = attachmentOf(id, referenced, short(id))
      if (isScreenRef(attachment)) found = attachment
      return
    }
    if (referenced.type === "message") {
      for (const inner of blockPartRefs(referenced)) consider(inner)
      return
    }
    if (referenced.type === "process" && isObject(referenced.payload)) {
      const part = referenced.payload["part"]
      if (isObject(part) && part["kind"] === "block" && typeof part["block"] === "string") consider(part["block"])
    }
  }
  for (const block of page.trajectory) {
    if (block.type !== "message") continue
    for (const id of blockPartRefs(block)) consider(id)
  }
  for (const id of page.head.inputQueue) consider(id)
  return found
}

/** Project the trajectory into feed items. Chat mode keeps user/assistant
 * bubbles; trace mode adds system, calls, results and non-message blocks. */
export const buildFeed = (page: HeadPage, mode: FeedMode): readonly FeedItem[] => {
  const callTool = new Map<string, string>()
  const callFile = new Map<string, string>()
  const callStatus = new Map<string, string>()
  for (const block of page.trajectory) {
    if (block.type !== "message" || !isObject(block.payload)) continue
    const payload = block.payload
    if (payload["role"] === "tool_call" && typeof payload["tool"] === "string") {
      callTool.set(block.id, payload["tool"])
      const input = payload["input"]
      if (isObject(input) && typeof input["file"] === "string") callFile.set(block.id, input["file"])
    }
    if (payload["role"] === "tool_result" && typeof payload["call"] === "string" && typeof payload["status"] === "string") {
      callStatus.set(payload["call"], payload["status"])
    }
  }

  const items: FeedItem[] = []
  /** Blocks already standing as a screen row: one screen, one chip. */
  const pinnedScreens = new Set<string>()
  /** Identities already standing, so a revision recognizes its own card. */
  const specIdentities = new Set<string>()
  /** Every revision drawn, with the place it stands on the trajectory: the
   * fold below gives each one the acts it received while it was live. */
  const revisions: { index: number; identity: string; at: number; spec: Spec }[] = []
  const acts = actsOf(page)
  let position = -1
  for (const block of page.trajectory) {
    position += 1
    if (block.type !== "message") {
      if (mode === "trace") {
        items.push({ kind: "card", id: block.id, title: block.type, tone: "muted", body: clip(pretty(block.payload)) })
      }
      continue
    }
    if (!isObject(block.payload)) continue
    const payload = block.payload
    const role = payload["role"]

    if (role === "user" || role === "assistant") {
      // CHAT IS WHAT THE USER AND THE MODEL SAID — and the question is
      // whose WORDS a record carries, never who wrote the record down. The
      // machine authors constantly: it CARRIES the user's message onto the
      // trajectory (a landing holds nothing but a reference to it), and it
      // also SPEAKS — a fault a page could not draw, the account of a pass
      // that died. A live tape printed one of the latter raw into the
      // transcript as if the user had typed a JSON object at their own
      // machine; reading the law as "machine-authored is machinery" then
      // took the user's own greeting out of their chat with it. So the test
      // FOLLOWS THE CARRIAGE: a record stands for the words it ultimately
      // holds, and a landing that carries the machine's own report is that
      // report — which is how the same JSON came back a second time, one
      // wrapper deeper. What the user must know reaches them as a notice.
      if (mode === "chat" && isMachinery(block, page.linked)) continue
      if (mode === "chat" && role === "assistant" && block.provenance.kind !== "llm") continue
      // A screen event is an act the user performed ON the screen: the
      // screen already shows it. Chat suppresses the record — the raw event
      // block and the machine wrapper that lands it alike; trace keeps it.
      const screenEvent = isScreenEvent(block) ? block : landedScreenEvent(block, page.linked)
      if (screenEvent !== undefined) {
        if (mode === "trace") {
          items.push({
            kind: "card",
            id: block.id,
            title: "screen event",
            tone: "muted",
            body: clip(pretty((screenEvent.payload as { [k: string]: JsonValue })["parts"] ?? null), 400),
          })
        }
        continue
      }
      // A JSON part that IS an interface (the road a tool result takes;
      // a model authors its spec in text, read below).
      const spec = specOfParts(payload["parts"] ?? null)
      // The parts IN ORDER: a page written between two paragraphs stands
      // between them, and its chip never floats to the top of the message.
      const walked = walkParts(payload["parts"] ?? null, page.linked)
      const extras = walked.flatMap((item) => (item.kind === "extra" ? [item.text] : []))
      // A page shows in the pane; the feed keeps its chip, standing on
      // its own — never a tile inside a message bubble.
      const files = walked.flatMap((item) => (item.kind === "file" && !isScreenRef(item.ref) ? [item.ref] : []))
      let carried = true
      let drawn = 0
      const bubble = (text: string): void => {
        const own = carried ? extras : []
        const tiles = carried ? files : []
        if (text === "" && own.length === 0 && tiles.length === 0) return
        drawn += 1
        items.push({
          kind: "bubble",
          id: carried ? block.id : `${block.id}:t${String(drawn)}`,
          source: block.id,
          role,
          text,
          extras: own,
          attachments: tiles,
        })
        carried = false
      }
      const screenRow = (id: string, view: Screen["view"]): void => {
        items.push({ kind: "screen", id: `${block.id}:${id}`, source: block.id, block: id, view })
      }
      const cardRow = (drawnSpec: Spec): void => {
        // A revision stands at ITS OWN place: the feed is the record's
        // projection, and a chat reads as a log — an interface that
        // rewrites itself higher up hides what the user chose two steps
        // ago and moves the action out of sight. `at` carries IDENTITY
        // only: every revision of one card shares its block, so acts keep
        // naming the same thing and the live revision keeps receiving
        // them. Data is filled in the pass below, once the spans are known.
        const identity = drawnSpec.at !== undefined && specIdentities.has(drawnSpec.at) ? drawnSpec.at : block.id
        specIdentities.add(identity)
        revisions.push({ index: items.length, identity, at: position, spec: drawnSpec })
        items.push({
          kind: "screen",
          id: `${block.id}:spec`,
          source: block.id,
          block: identity,
          view: { kind: "spec", spec: drawnSpec, data: drawnSpec.data },
        })
      }
      for (const item of walked) {
        if (item.kind === "extra") continue
        if (item.kind === "file") {
          if (!isScreenRef(item.ref)) continue
          pinnedScreens.add(item.ref.block)
          screenRow(item.ref.block, { kind: "page", item: item.ref })
          continue
        }
        // ONE reading for both projections (spec.ts readMessage): words,
        // interface, words — in the order the model wrote them.
        if (spec !== undefined) {
          bubble(item.text)
          continue
        }
        for (const segment of readMessage(item.text).segments) {
          if (segment.kind === "unreadable") {
            // What the model meant to draw and the surface could not read.
            // Its source is machinery and never becomes chat text; the row
            // says plainly that something was meant to stand here.
            drawn += 1
            items.push({
              kind: "card",
              id: `${block.id}:unreadable${String(drawn)}`,
              source: block.id,
              title: "interface",
              tone: "muted",
              body: "could not be read — the machine reported it to its author",
            })
          } else if (segment.kind === "text") bubble(segment.text)
          // A write into a card that already stands draws NO row: what it
          // changes is that card, and the fold below has it already.
          else if (segment.kind === "patch") continue
          else if (segment.kind === "card") cardRow(segment.spec)
          else if (segment.kind === "pin") {
            // Pointing at a screen shows it; the envelope itself is
            // machinery and never becomes chat text. One screen keeps one
            // chip, so a pin of a block already in the feed adds no row.
            const referenced = page.linked[segment.block]
            if (referenced === undefined || referenced.type !== "blob" || pinnedScreens.has(segment.block)) continue
            pinnedScreens.add(segment.block)
            screenRow(segment.block, { kind: "page", item: attachmentOf(segment.block, referenced, short(segment.block)) })
          }
        }
      }
      // Nothing was drawn to carry them: the extras and files still belong
      // to this block, and a message never loses its own content.
      if (carried) bubble("")
      if (spec !== undefined) cardRow(spec)
      continue
    }
    // Agent artifacts surface in every mode: bytes are content, unlike the
    // call machinery around them.
    if (role === "tool_result" && typeof payload["call"] === "string") {
      const artifacts = resultAttachments(payload, page.linked, callFile.get(payload["call"]))
      for (const screen of artifacts.filter(isScreenRef)) {
        pinnedScreens.add(screen.block)
        items.push({
          kind: "screen",
          id: `${block.id}:${screen.block}`,
          source: block.id,
          block: screen.block,
          view: { kind: "page", item: screen },
        })
      }
      const files = artifacts.filter((artifact) => !isScreenRef(artifact))
      if (files.length > 0) {
        items.push({ kind: "files", id: `${block.id}:files`, source: block.id, items: files })
      }
    }
    if (mode !== "trace") continue

    if (role === "system") {
      const { text } = resolveParts(payload["parts"] ?? null, page.linked)
      items.push({ kind: "card", id: block.id, title: "system", tone: "muted", body: clip(text, 400) })
      continue
    }
    if (role === "tool_call" && typeof payload["tool"] === "string") {
      const rejected = payload["targets"] === null
      const fault = payload["fault"]
      const status = rejected
        ? `rejected · ${isObject(fault) && typeof fault["code"] === "string" ? fault["code"] : "fault"}`
        : (callStatus.get(block.id) ?? "pending")
      items.push({
        kind: "card",
        id: block.id,
        title: `→ ${payload["tool"]}`,
        status,
        tone: rejected ? "bad" : resultTone(status),
        body: clip(pretty(payload["input"] ?? null)),
      })
      continue
    }
    if (role === "tool_result" && typeof payload["call"] === "string") {
      const status = typeof payload["status"] === "string" ? payload["status"] : "ok"
      const body: { [key: string]: JsonValue } = {}
      for (const key of Object.keys(payload)) {
        if (key !== "role" && key !== "call" && key !== "status") body[key] = payload[key] as JsonValue
      }
      items.push({
        kind: "card",
        id: block.id,
        title: `← ${callTool.get(payload["call"]) ?? short(payload["call"])}`,
        status,
        tone: resultTone(status),
        // An absent body is an absent key, never a present undefined.
        ...(Object.keys(body).length === 0 ? {} : { body: clip(pretty(body)) }),
      })
    }
  }
  // Each revision folds the acts it received WHILE IT WAS LIVE: the next
  // revision of the same card ends its span. So a replaced card keeps
  // showing what stood there, and a fresh revision — the model starting
  // over — is not overwritten by yesterday's choices.
  for (const [order, revision] of revisions.entries()) {
    const next = revisions.slice(order + 1).find((later) => later.identity === revision.identity)
    const span = acts.filter(
      (act) => act.screen === revision.identity && act.at > revision.at && (next === undefined || act.at <= next.at),
    )
    const row = items[revision.index] as Screen
    items[revision.index] = {
      ...row,
      ...(next === undefined ? {} : { superseded: true }),
      view: { kind: "spec", spec: revision.spec, data: foldData(revision.spec, span.map((act) => act.data)) },
    }
  }
  return items
}

/**
 * WHAT THE SURFACE COULD NOT DRAW, in the author's own terms.
 *
 * The model is the only one who can mend an interface and the only one who
 * cannot see it. The machine already answers the half it can judge — a
 * declared fence whose JSON does not parse. This is the other half, and
 * only the surface knows it: a component of a type this display has never
 * drawn, a child id that points at nothing, a line whose binding resolved
 * to nothing and left a blank where a sentence was meant to stand, a write
 * addressed to a card that is not here.
 *
 * Facts only, in the words of the thing that failed. No advice, no
 * scolding, and nothing about what the model "should" have written: the
 * author reads what happened and decides.
 */
export type Undrawn = Readonly<{ block: string; facts: readonly string[] }>

const writtenText = (value: JsonValue | undefined): string | undefined =>
  typeof value === "string" && value.includes("${") ? value : undefined

/** Screens this conversation has ALREADY told their author about: the
 * report stands on the record, so a reload never says it twice. */
export const reportedScreens = (page: HeadPage): ReadonlySet<string> => {
  const said = new Set<string>()
  const consider = (block: BlockView | undefined): void => {
    if (block === undefined || !isObject(block.payload)) return
    const parts = block.payload["parts"]
    if (!Array.isArray(parts)) return
    for (const part of parts) {
      if (!isObject(part) || part["kind"] !== "json" || !isObject(part["value"])) continue
      const value = part["value"]
      const screen = value["screen"]
      if (value["fault"] !== undefined && isObject(screen) && typeof screen["block"] === "string") {
        said.add(screen["block"])
      }
    }
  }
  for (const block of page.trajectory) {
    consider(block)
    for (const id of blockPartRefs(block)) consider(page.linked[id])
  }
  for (const id of page.head.inputQueue) consider(page.linked[id])
  return said
}

/** What a display can do, in its own words: the types it draws, the ones
 * it wires a press on, and the ones it draws children for. The display
 * states this beside the catalog it announces, so what it PROMISES and
 * what it reports as undrawn can never disagree. */
export type Display = Readonly<{
  draws: readonly string[]
  presses: readonly string[]
  nests: readonly string[]
}>

export const undrawnOf = (page: HeadPage, display: Display): readonly Undrawn[] => {
  const drawable = new Set(display.draws)
  const presses = new Set(display.presses)
  const nests = new Set(display.nests)
  const found = new Map<string, string[]>()
  const note = (block: string, fact: string): void => {
    const facts = found.get(block) ?? []
    if (!facts.includes(fact)) facts.push(fact)
    found.set(block, facts)
  }
  const cards = new Set<string>()
  const rows = buildFeed(page, "chat")
  for (const row of rows) {
    if (row.kind !== "screen" || row.view.kind !== "spec") continue
    cards.add(row.block)
    if (row.superseded === true) continue
    const { spec, data } = row.view
    const ids = new Set(spec.components.map((component) => component.id))
    for (const component of spec.components) {
      if (!drawable.has(component.type)) {
        // A component that never appeared is ONE fact: what else is
        // strange about it says nothing the author can act on.
        note(row.source, `component "${component.id}" has type "${component.type}", which this surface does not draw`)
        continue
      }
      const children = Array.isArray(component["children"]) ? component["children"] : []
      for (const child of children) {
        if (typeof child === "string" && !ids.has(child)) {
          note(row.source, `component "${component.id}" points at "${child}", which is not in this interface`)
        }
      }
      // DEAD ENDS: lawful, drawn, and not what the author meant. An
      // action on something this surface never makes pressable, children
      // under something that draws none, a choice with nothing to choose.
      if (children.length > 0 && !nests.has(component.type)) {
        note(row.source, `component "${component.id}" of type "${component.type}" carries children, which this surface draws none of`)
      }
      if (component["action"] !== undefined && !presses.has(component.type)) {
        note(
          row.source,
          `component "${component.id}" of type "${component.type}" carries an action, and this surface wires no press on it`,
        )
      }
      if (component.type === "choice" && !(Array.isArray(component["options"]) && component["options"].length > 0)) {
        note(row.source, `component "${component.id}" is a choice with no options, so there is nothing to choose`)
      }
      for (const written of [writtenText(component["text"]), writtenText(component["label"])]) {
        if (written === undefined) continue
        for (const empty of unresolved(written, data)) {
          note(row.source, `in "${component.id}", ${empty.binding} rendered nothing: ${empty.reason}`)
        }
      }
    }
  }
  // A write is answered by the card it names, or by nobody at all.
  for (const block of page.trajectory) {
    for (const patch of writtenPatchesOf(block)) {
      if (!cards.has(patch.at)) {
        note(block.id, `a write named the card ${short(patch.at)}, which is not in this conversation`)
      }
    }
  }
  return [...found].map(([block, facts]) => ({ block, facts }))
}
