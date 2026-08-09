// Explicit extensions: this projection is under witness from the root
// suite, and Node's resolver has no bundler to guess them for it.
import { type BlockView, type HeadPage } from "./api.ts"
import { type JsonValue, isObject } from "./json.ts"
import { blockPartRefs, heldRecords } from "./page-scan.ts"
import { type ScreenPatch, type Spec, type WrittenScreen, foldData, readPatch, writtenScreenOf } from "./spec.ts"
import { readMessage } from "./message-view.ts"
import { SCREEN_MEDIA_TYPE, screenEntryOf, splitWrittenScreens } from "../../aci/written-screen.ts"
import { readTree } from "../../aci/tree.ts"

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
  /** A screen TREE (§11): many files under one manifest block, served
   * from their own origin so the page's relative paths resolve. The block
   * is the manifest, and the bytes behind it are its entry's. */
  tree?: true
}>

/** Words and nothing else: an attachment never rides INSIDE a bubble — it
 * stands as its own files row, at its place among the words. */
export type Bubble = Readonly<{
  kind: "bubble"
  id: string
  role: "user" | "assistant"
  text: string
  extras: readonly string[]
  /** The block this bubble came from. REQUIRED of every row whose id is
   * not itself a block id: the chronology is claimed per block, so a
   * derived row without an anchor claims a fresh place and drifts to the
   * tail of the feed on the next full read. */
  source?: string
  /** Accepted by the machine, not landed yet: the row renders dimmed. */
  pending?: true
}>

/** A bare attachment row — a user's files, an agent's artifacts — standing
 * on its own, never inside a bubble. `source` is the block it came from —
 * the chronological anchor; `role` is the side it reads from. */
export type Files = Readonly<{
  kind: "files"
  id: string
  source: string
  role: "user" | "assistant"
  items: readonly AttachmentRef[]
  pending?: true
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
  pending?: true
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
  pending?: true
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
type PartItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "extra"; text: string }>
  | Readonly<{ kind: "file"; ref: AttachmentRef }>
  | Readonly<{ kind: "written"; written: WrittenScreen; source: string }>

/**
 * A json part that IS an interface — the envelope alone, with nothing
 * beside it. ONE reader (spec.ts writtenScreenOf) at every carriage depth:
 * a spec riding a landed sys_send once printed as a raw-JSON extra with no
 * card anywhere, because only top-level parts were asked. A screen EVENT
 * ({screen, event}) or a machine report ({screen, fault}) carries the
 * envelope BESIDE its own facts and stays what it is — the act fold and
 * the trace lane own those readings.
 */
const writtenPart = (value: JsonValue): WrittenScreen | undefined => {
  if (!isObject(value)) return undefined
  if (!Object.keys(value).every((key) => key === "screen" || key === "surface")) return undefined
  return writtenScreenOf(value)
}

/** Walk message parts into displayable pieces, resolving up to two levels
 * of block references through the linked map (landing -> attachment
 * message -> blob). The "attached file:" line becomes the tile label
 * instead of bubble text. */
const walkParts = (
  parts: JsonValue,
  linked: Readonly<{ [id: string]: BlockView }>,
  depth = 0,
): readonly PartItem[] => {
  if (!Array.isArray(parts)) return []
  const items: PartItem[] = []
  const text = (t: string): number => items.push({ kind: "text", text: t })
  const extra = (t: string): number => items.push({ kind: "extra", text: t })
  const attachment = (ref: AttachmentRef): number => items.push({ kind: "file", ref })
  let pendingLabel: string | undefined
  for (const part of parts) {
    if (!isObject(part)) continue
    if (part["kind"] === "text" && typeof part["text"] === "string") {
      const labelled = ATTACHED_LABEL.exec(part["text"])
      if (labelled !== null) {
        pendingLabel = labelled[1]!
        continue
      }
      text(part["text"])
      continue
    }
    if (part["kind"] === "json") {
      const written = writtenPart(part["value"] ?? null)
      if (written !== undefined) items.push({ kind: "written", written, source: clip(pretty(part["value"] ?? null)) })
      else extra(clip(pretty(part["value"] ?? null)))
      continue
    }
    if (part["kind"] === "block" && typeof part["block"] === "string") {
      const id = part["block"]
      const referenced = linked[id]
      if (referenced === undefined || depth > 1) {
        extra(`[block ${short(id)}]`)
        continue
      }
      if (referenced.type === "blob") {
        attachment(attachmentOf(id, referenced, pendingLabel ?? short(id)))
        pendingLabel = undefined
        continue
      }
      if (referenced.type === "message" && isObject(referenced.payload)) {
        // A manifest is not a message to unfold: it is ONE screen, and its
        // files are its own, reached through its origin and never spilled
        // into the chat as loose attachments.
        const manifest = treeRefOf(id, referenced, linked)
        if (manifest !== undefined) {
          items.push({ kind: "file", ref: manifest })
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
          extra(clip(inner["text"]))
        } else if (inner !== undefined && inner["kind"] === "json") {
          const written = writtenPart(inner["value"] ?? null)
          if (written !== undefined) items.push({ kind: "written", written, source: clip(pretty(inner["value"] ?? null)) })
          else extra(clip(pretty(inner["value"] ?? null)))
        } else if (inner !== undefined && inner["kind"] === "block" && typeof inner["block"] === "string") {
          const blob = linked[inner["block"]]
          if (blob !== undefined && blob.type === "blob") {
            attachment(attachmentOf(inner["block"], blob, pendingLabel ?? short(inner["block"])))
            pendingLabel = undefined
          } else {
            extra(`[block ${short(inner["block"])}]`)
          }
        }
        continue
      }
      extra(`[${referenced.type} ${short(id)}]`)
    }
  }
  return items
}

/** The flattened reading, for the projections that need one string: the
 * fold OVER the walk, never a second walk of its own. */
const resolveParts = (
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

/**
 * Whether a record's words belong in the CHAT — ONE reading, shared by
 * the queue projection and the landed trajectory alike, because a record
 * never changes its chat face by landing. A live tape paid for the split
 * twice: the landed lane learned to follow the carriage and hide the
 * machine's own reports, while the queue lane kept a weaker filter of its
 * own — and the next machine report (a screen fault riding the queue
 * while the model composed its answer) printed in the chat as if the user
 * had typed a JSON object at their own machine. Machinery at any wrapping
 * depth and screen acts stay off the chat; trace shows them.
 */
const speaksInChat = (block: BlockView, linked: Readonly<{ [id: string]: BlockView }>): boolean =>
  !isMachinery(block, linked) && !isScreenEvent(block) && landedScreenEvent(block, linked) === undefined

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
const isScreenEvent = (block: BlockView): boolean =>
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
export const writtenPatchesOf = (block: BlockView): readonly ScreenPatch[] => {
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
  // ONE walk (page-scan.ts): the trajectory, everything carried behind its
  // wrappers, and the queue — an act is found wherever it stands, and
  // "one wrapper deeper" is a class that cannot recur here.
  const acts: Act[] = []
  for (const { block, at } of heldRecords(page)) {
    const act = screenActOf(block)
    if (act !== undefined) acts.push({ screen: act.screen, data: act.data, at })
    for (const patch of writtenPatchesOf(block)) acts.push({ screen: patch.at, data: patch.data, at })
  }
  return acts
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
const isScreenRef = (attachment: AttachmentRef): boolean => attachment.mediaType === SCREEN_MEDIA_TYPE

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
/** A tree manifest as the one attachment it is: the manifest block is
 * the screen, its files are its body. The SAME reading walkParts uses —
 * two builders of this ref once let the face resolver see THROUGH a
 * manifest to its entry blob and open it naked: /blobs/<html> has no
 * directory, ./game.js died, and a live model rebuilt a CORRECT
 * tree three times fighting the glass's own bug. */
const treeRef = (
  id: string,
  held: NonNullable<ReturnType<typeof readTree>>,
  linked: Readonly<{ [id: string]: BlockView }>,
): AttachmentRef => {
  const sizes = [...held.files.values()].map((file) => {
    const blob = linked[file]
    return isObject(blob?.payload) && typeof blob.payload["size"] === "number" ? blob.payload["size"] : 0
  })
  return {
    block: id,
    mediaType: SCREEN_MEDIA_TYPE,
    size: sizes.reduce((total, size) => total + size, 0),
    label: screenEntryOf(held.files) ?? `${String(held.files.size)} files`,
    tree: true,
  }
}

const treeRefOf = (
  id: string,
  block: BlockView,
  linked: Readonly<{ [id: string]: BlockView }>,
): AttachmentRef | undefined => {
  if (block.type !== "message" || !isObject(block.payload)) return undefined
  const held = readTree(block.payload as never)
  if (held === undefined) return undefined
  return treeRef(id, held, linked)
}

export const newestScreenOf = (page: HeadPage): AttachmentRef | undefined => {
  // ONE walk (page-scan.ts): a screen is found wherever it stands —
  // behind a landing, in a message part, or still waiting in the queue.
  // A MANIFEST is the screen; the file blobs behind it are its body and
  // never stand as screens of their own. And TRANSPORT IS NOT DELIVERY:
  // only a record carried by the author's own words (a user attachment,
  // an assistant pin, a settled manifest) wears the face — a live tape
  // watched an imported entry blob, carried only by its import's tool
  // result, stand up as the newest screen, render naked without its
  // siblings, and fire a false single-file fault at an author who was
  // mid-delivery; the stale fault then talked the author into wrecking
  // the correct tree it had already shipped.
  let found: AttachmentRef | undefined
  const bodies = new Set<string>()
  for (const { id, block, carrier } of heldRecords(page)) {
    if (carrier !== "user" && carrier !== "assistant") continue
    const held = block.type === "message" && isObject(block.payload) ? readTree(block.payload as never) : undefined
    if (held !== undefined) {
      found = treeRef(id, held, page.linked)
      for (const file of held.files.values()) bodies.add(file)
      continue
    }
    if (block.type !== "blob" || bodies.has(id)) continue
    const attachment = attachmentOf(id, block, short(id))
    if (isScreenRef(attachment)) found = attachment
  }
  return found
}

/** Project the trajectory into feed items. Chat mode keeps user/assistant
 * bubbles; trace mode adds system, calls, results and non-message blocks. */
export const buildFeed = (page: HeadPage, mode: FeedMode): readonly FeedItem[] => {
  const callTool = new Map<string, string>()
  const callFile = new Map<string, string>()
  const callStatus = new Map<string, string>()
  /** Every ref name's targets, in trajectory order: the record of a screen
   * being REVISED. Re-pointing a name is how a page gets its next version
   * — the same identity law specs carry in `at`, already on the tape. */
  const refTargets = new Map<string, string[]>()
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
      const ref = payload["ref"]
      if (isObject(ref) && typeof ref["name"] === "string" && typeof ref["block"] === "string") {
        const targets = refTargets.get(ref["name"]) ?? []
        if (targets[targets.length - 1] !== ref["block"]) targets.push(ref["block"])
        refTargets.set(ref["name"], targets)
      }
    }
  }
  /** A page some name LEFT: a former target never current under any name.
   * Its chip is history — a live tape kept three revisions of one game as
   * three equally live chips, two of them the broken versions the model
   * had already replaced. */
  const current = new Set<string>()
  const former = new Set<string>()
  for (const targets of refTargets.values()) {
    for (const [at, target] of targets.entries()) {
      if (at === targets.length - 1) current.add(target)
      else former.add(target)
    }
  }
  const replacedPages = new Set([...former].filter((block) => !current.has(block)))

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

  /**
   * ONE row construction for a chat message, wherever the record stands —
   * landed on the trajectory or still waiting in the machine's queue. Two
   * assemblies once meant two laws: the queue lane flattened parts and
   * printed a card fence as naked JSON while the landed lane drew it, and
   * the same message changed its face by landing. `pending` marks rows
   * whose block the machine accepted but has not landed yet.
   */
  const renderMessage = (
    block: BlockView,
    payload: Readonly<{ [key: string]: JsonValue }>,
    role: "user" | "assistant",
    pending: boolean,
  ): void => {
    const flag = pending ? { pending: true as const } : {}
    // CHAT IS WHAT THE USER AND THE MODEL SAID — and the question is
    // whose WORDS a record carries, never who wrote the record down. The
    // machine authors constantly: it CARRIES the user's message onto the
    // trajectory (a landing holds nothing but a reference to it), and it
    // also SPEAKS — a fault a page could not draw, the account of a pass
    // that died. A live tape printed one of the latter raw into the
    // transcript as if the user had typed a JSON object at their own
    // machine; reading the law as "machine-authored is machinery" then
    // took the user's own greeting out of their chat with it. So the test
    // FOLLOWS THE CARRIAGE (speaksInChat): a record stands for the words
    // it ultimately holds, and a landing that carries the machine's own
    // report is that report. What the user must know reaches them as a
    // notice.
    if (mode === "chat" && !speaksInChat(block, page.linked)) return
    if (mode === "chat" && role === "assistant" && block.provenance.kind !== "llm") return
    // A screen event is an act the user performed ON the screen: the
    // screen already shows it. Chat suppressed the record above
    // (speaksInChat) — the raw event block and the machine wrapper that
    // lands it alike; trace shows it as a muted card.
    if (mode === "trace") {
      const screenEvent = isScreenEvent(block) ? block : landedScreenEvent(block, page.linked)
      if (screenEvent !== undefined) {
        items.push({
          kind: "card",
          id: block.id,
          title: "screen event",
          tone: "muted",
          body: clip(pretty((screenEvent.payload as { [k: string]: JsonValue })["parts"] ?? null), 400),
          ...flag,
        })
        return
      }
    }
    // The parts IN ORDER: a page written between two paragraphs stands
    // between them, and its chip never floats to the top of the message.
    const walked = walkParts(payload["parts"] ?? null, page.linked)
    const extras = walked.flatMap((item) => (item.kind === "extra" ? [item.text] : []))
    let carried = true
    let drawn = 0
    const bubble = (text: string): void => {
      const own = carried ? extras : []
      if (text === "" && own.length === 0) return
      drawn += 1
      items.push({
        kind: "bubble",
        id: carried ? block.id : `${block.id}:t${String(drawn)}`,
        source: block.id,
        role,
        text,
        extras: own,
        ...flag,
      })
      carried = false
    }
    // An attachment never rides inside a bubble: consecutive ones gather
    // into ONE files row, standing at their place among the words — the
    // same order law a written page keeps.
    let tiles: AttachmentRef[] = []
    let fileRows = 0
    const flushFiles = (): void => {
      if (tiles.length === 0) return
      fileRows += 1
      items.push({
        kind: "files",
        id: `${block.id}:files${String(fileRows)}`,
        source: block.id,
        role,
        items: tiles,
        ...flag,
      })
      tiles = []
    }
    const screenRow = (id: string, view: Screen["view"]): void => {
      items.push({
        kind: "screen",
        id: `${block.id}:${id}`,
        source: block.id,
        block: id,
        ...(replacedPages.has(id) ? { superseded: true } : {}),
        ...flag,
        view,
      })
    }
    // Pointing at a screen shows it; the envelope itself is machinery and
    // never becomes chat text. One screen keeps one chip, so a pin of a
    // block already in the feed adds no row. But a pin naming a block the
    // page does NOT hold falls back to the WORDS that made the claim: a
    // live tape's chat showed "here is the page" and then silently
    // nothing, because the display swallowed a refused claim — the record
    // refused it loudly, and the glass must not hide the evidence.
    const pinRow = (id: string, source: string): void => {
      const referenced = page.linked[id]
      if (referenced !== undefined && referenced.type === "blob") {
        if (pinnedScreens.has(id)) return
        pinnedScreens.add(id)
        screenRow(id, { kind: "page", item: attachmentOf(id, referenced, short(id)) })
        return
      }
      bubble(source)
    }
    let specRows = 0
    const cardRow = (drawnSpec: Spec): void => {
      // A revision stands at ITS OWN place: the feed is the record's
      // projection, and a chat reads as a log — an interface that
      // rewrites itself higher up hides what the user chose two steps
      // ago and moves the action out of sight. `at` carries IDENTITY
      // only: every revision of one card shares its block, so acts keep
      // naming the same thing and the live revision keeps receiving
      // them. Sibling cards of one message are distinct interfaces, not
      // revisions of each other: each takes its own identity. Data is
      // filled in the pass below, once the spans are known.
      specRows += 1
      const identity =
        drawnSpec.at !== undefined && specIdentities.has(drawnSpec.at)
          ? drawnSpec.at
          : specRows === 1
            ? block.id
            : `${block.id}:${String(specRows)}`
      specIdentities.add(identity)
      revisions.push({ index: items.length, identity, at: position, spec: drawnSpec })
      items.push({
        kind: "screen",
        id: `${block.id}:spec${specRows === 1 ? "" : String(specRows)}`,
        source: block.id,
        block: identity,
        ...flag,
        view: { kind: "spec", spec: drawnSpec, data: drawnSpec.data },
      })
    }
    for (const item of walked) {
      if (item.kind === "extra") continue
      if (item.kind === "file" && !isScreenRef(item.ref)) {
        tiles.push(item.ref)
        continue
      }
      flushFiles()
      if (item.kind === "file") {
        pinnedScreens.add(item.ref.block)
        screenRow(item.ref.block, { kind: "page", item: item.ref })
        continue
      }
      // A json part that IS an interface takes its face here — the same
      // three faces a written envelope takes below, through the one
      // reader. A patch draws no row: what it changes is the card it
      // names, and the fold below has it already.
      if (item.kind === "written") {
        if (item.written.kind === "spec") cardRow(item.written.spec)
        else if (item.written.kind === "pin") pinRow(item.written.block, item.source)
        continue
      }
      // ONE reading for both projections (message-view.ts readMessage):
      // words, interface, words — in the order the model wrote them.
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
            ...flag,
          })
        } else if (segment.kind === "text") bubble(segment.text)
        // A page fence in a SETTLED record is an authored fence that never
        // went through the machine's settlement (the model's own fences
        // leave as bytes before landing): the words are the author's and
        // stay visible as words — a reader is total, and a segment with
        // no branch is a datum silently dropped from the chat.
        else if (segment.kind === "page") bubble(segment.html)
        // A write into a card that already stands draws NO row: what it
        // changes is that card, and the fold below has it already.
        else if (segment.kind === "patch") continue
        else if (segment.kind === "card") cardRow(segment.spec)
        else if (segment.kind === "pin") pinRow(segment.block, segment.source)
      }
    }
    flushFiles()
    // Nothing was drawn to carry them: the extras still belong to this
    // block, and a message never loses its own content.
    if (carried) bubble("")
  }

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
      renderMessage(block, payload, role, false)
      continue
    }
    // Agent artifacts surface in every mode: bytes are content, unlike the
    // call machinery around them. TRANSPORT IS NOT DELIVERY here too: a
    // tool result's html cargo is a FILE that arrived, never a screen row
    // — the same carrier law newestScreenOf reads. The pane and the chip
    // come when the author's own words deliver it (a pin, a fence, a
    // settled tree); until then the tile keeps it reachable by hand.
    if (role === "tool_result" && typeof payload["call"] === "string") {
      const artifacts = resultAttachments(payload, page.linked, callFile.get(payload["call"]))
      if (artifacts.length > 0) {
        items.push({ kind: "files", id: `${block.id}:files`, source: block.id, role: "assistant", items: artifacts })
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
  // THE MACHINE'S QUEUE, same construction: inputs it accepted but has
  // not landed yet render as pending rows from the machine's own state,
  // so a reload mid-Step never hides what the user already said. The
  // clock continues the trajectory's, matching page-scan's — queued acts
  // fold after every landed one.
  for (const id of page.head.inputQueue) {
    position += 1
    const block = page.linked[id]
    if (block === undefined || block.type !== "message" || !isObject(block.payload)) continue
    if (block.payload["role"] !== "user") continue
    renderMessage(block, block.payload, "user", true)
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
